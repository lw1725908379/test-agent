/**
 * g5-dev-g5-06：ROW-316（刷新与联机房观察洗钱台）专属能力 flow（DEV-G5-06 独占）。
 *
 * 产品源码（D:\codes\redname @ 47d35716ec，只读）：
 *   - 洗钱台：`core/systems/base/laundering.ts`（Bench 字段 dirty/clean/active/elapsed/launderTickH/cableCut；
 *     `loadLaunder` 建筑现金→bench.dirty（需 bankOpen、<=launderCap）；`setLaunderActive` 开关；`tickDesk` 每 30s 周期
 *     按 launderBreakdown 速率结算 → `settle` 按 cleanModifier(1.0) 记入 bench.clean；`registerSystem base_laundering tickServer` 在 !g.hosted 时 tickLaundry）；
 *     `core/systems/base/index.ts:344-360 base.deposit`（ownBuilding+enterableBuilding+距建筑≤6m+cashCap，bld_trailer cashCap=5,000,000）、
 *     `:692-698 commandBench`、`:1084-1099 base.launder/base.launderActive/base.takeDirty/base.takeClean`；`core/data/laundering.ts:20-44`（periodSec=30s、cleanModifier=1.0、baseHourlyL0 等）。
 *   - 单机存档/刷新：`core/soloSave.ts:5-13,51-88`（slot 键 `robrun.slot.<slot>.robrun.save` = {profile,server}）；
 *     `core/game.ts:500-524`（load 恢复 server + advance(offlineSec) → tickServer 离线推进洗钱）；`:562-606 save/writeSave`；
 *     `main.ts:1054-1058 pagehide → g.save()`；`ui/boot.ts:18-28 showHome`（本地已有州服 → panels.open("map")）；
 *     `ui/panels/servers.ts:111-116 startSoloFromMenu`（hasServer → showHome）；
 *   - 建地与 GM：`core/systems/tools.ts:186 gmRent`、`core/systems/base/index.ts:262-291 gmClaimPlot`（newStarterBuildings → bld_trailer，builtin bench_launder）。
 *   - 建筑现金口径（deployed>local，v10053）：`base.deposit` 把现金以 `cash_1` 堆写入 `b.storage.slots`；`base.launder`/`base.withdraw` 按
 *     `invCount(storage,"cash_1") + 旧 b.cash` 取建筑热钱（`core/inventory.ts:354,574,564-569` 现金堆/容量；部署包
 *     `startMenu-C94izH6p.js` 的 `jl`/`fs`、`prison-DIqdR73u.js` 的 `rc`/`ic`/`ac`/`oc`）。读快照须归一现金堆，不能只读 `b.cash`。
 *   - 刷新续档进据点：`travel.go` 落点可能早于加载遮罩消失（`render/input.ts:335-338,925` 输入门禁），按
 *     `[data-rn-component="loading-screen"]` + playerReady 连采两次稳态再判定，硬断言仍要求 loading 隐藏。
 *     整页刷新只等导航提交（`waitUntil:"commit"`），主菜单/场景就绪仍由 `pollUntil` 读产品状态；稳态连采仅 300ms 防抖，不以固定 sleep 替代状态轮询。
 *
 * 约束：只在隔离 incognito solo slot（b09_316）内 GM setup + 产品命令构造洗钱台状态，结束关闭 context；不触碰 lane/共享房；
 *       不写死坐标（自有建筑目标运行时读取 + prepareCityLootStand/resolveStand 站位）；等待全部 pollUntil 产品状态。
 */
import { pollUntil } from "./poll.mjs";
import { soloBackendGm, soloTravelTo, readSoloState, closeAllVisiblePanels } from "./b09-dev-b09-06.mjs";
import { readOwnBuildingTarget, actGame } from "./b08-dev-b08-02.mjs";
import { prepareCityLootStand } from "./loot-interact.mjs";
import { resolveStand } from "./stand.mjs";

/** 据点目的 id（如 "st0"）与场景 locId（"settlement:st0"）匹配。 */
function settleLocMatch(actual, want) {
  if (!actual || !want) return false;
  return actual === want || actual === `settlement:${want}` || `settlement:${actual}` === want;
}

/** 单机内 travel.go 到据点：目的 id 用 settlementId（st0），场景 locId 为 settlement:st0；轮询按两种形态匹配。 */
async function soloTravelToSettlement(page, settlementId, { timeoutMs = 45_000, reason = "solo-settlement-travel" } = {}) {
  const raw = String(settlementId ?? "");
  const destId = raw.startsWith("settlement:") ? raw.slice("settlement:".length) : raw;
  const res = await page.evaluate((id) => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    if (!g || typeof g.act !== "function") return { ok: false, reason: "no-game-act" };
    let ret = null;
    try { ret = g.act("travel.go", { id }); } catch (e) { return { ok: false, reason: String(e?.message ?? e).slice(0, 160) }; }
    return { ok: ret == null, ret: ret == null ? null : String(ret).slice(0, 160) };
  }, destId).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160) }));
  if (!res.ok) return { ok: false, stage: "command", reason: `travel.go-rejected:${res.reason ?? res.ret ?? "unknown"}`, command: res, state: await readSoloState(page) };
  const hit = await pollUntil(() => readSoloState(page), (s) => Boolean(s && settleLocMatch(s.locId, settlementId) && s.playerReady && !s.loadingVisible), {
    timeoutMs, pollMs: 200, label: `${reason}:${raw || "?"}`, log: false,
  });
  const state = hit.value ?? await readSoloState(page);
  return { ok: Boolean(hit.ok), stage: hit.ok ? "done" : "wait", command: res, state, reason: hit.ok ? null : `scene-not-ready:${raw}(loc=${state?.locId ?? "无"} loading=${state?.loadingVisible ?? "无"})` };
}

/** 读洗钱台/余额快照（g.p 钱包 + g.s.sys.base 建筑/bench + 场景/存档摘要）。 */
export function readLaunderState(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const p = g?.p ?? null;
    const loc = g?.loc ?? null;
    if (!g || !p) return { ok: false, reason: "game-not-ready" };
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
    const buildingCash = (b) => {
      const slots = Array.isArray(b?.storage?.slots) ? b.storage.slots : [];
      const stacked = slots.reduce((sum, stack) => sum + (stack?.id === "cash_1" && Number.isFinite(Number(stack?.n)) ? Number(stack.n) : 0), 0);
      return stacked + (num(b?.cash) ?? 0);
    };
    const baseCandidates = [];
    if (p.onlineHomestead?.base) baseCandidates.push(p.onlineHomestead.base);
    if (g.s?.sys?.base) baseCandidates.push(g.s.sys.base);
    const rawBuildings = [];
    for (const base of baseCandidates) {
      if (Array.isArray(base?.buildings)) rawBuildings.push(...base.buildings);
      if (base?.plots && typeof base.plots === "object") {
        for (const key of Object.keys(base.plots)) {
          const entry = base.plots[key];
          if (Array.isArray(entry?.buildings)) rawBuildings.push(...entry.buildings);
        }
      }
    }
    const seen = new Set();
    const buildings = [];
    for (const b of rawBuildings) {
      if (!b || !b.uid || seen.has(b.uid)) continue;
      seen.add(b.uid);
      buildings.push({
        uid: b.uid,
        item: b.item ?? null,
        cash: buildingCash(b),
        benches: (b.benches ?? []).map((x) => ({
          uid: x?.uid ?? null, item: x?.item ?? null,
          dirty: num(x?.dirty) ?? 0, clean: num(x?.clean) ?? 0,
          active: x?.active === true, cableCut: x?.cableCut === true,
          elapsed: num(x?.elapsed), launderTickH: num(x?.launderTickH),
        })),
      });
    }
    const plotId = p.onlineHomestead?.plotId ?? g.s?.sys?.world?.playerPlotId ?? g.world?.playerPlotId ?? null;
    let settlementId = null;
    if (typeof plotId === "string") {
      const m = plotId.match(/^st[0-9]+/);
      settlementId = m ? m[0] : null;
    }
    const loadEl = document.querySelector('[data-rn-component="loading-screen"]');
    const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && getComputedStyle(loadEl).display !== "none" && getComputedStyle(loadEl).visibility !== "hidden");
    const slotKeys = [];
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith("robrun.slot.")) slotKeys.push(k);
      }
    } catch { /* ignore */ }
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    const player = loc?.player ?? null;
    return {
      ok: true,
      remote: Boolean(g.remote),
      hasServer: Boolean(g.hasServer),
      locId: loc?.def?.id ?? null,
      locKind: loc?.def?.kind ?? null,
      loadingVisible,
      panels,
      href: String(location.href || ""),
      playerReady: Boolean(player && Number.isFinite(Number(player.x)) && Number.isFinite(Number(player.z))),
      player: player ? { x: num(player.x), y: num(player.y), z: num(player.z) } : null,
      bankOpen: p.bankOpen === true,
      wallet: { cash: num(p.cash) ?? 0, deposit: num(p.deposit) ?? 0, bcoin: num(p.bcoin) ?? 0 },
      plotId: plotId ?? null,
      settlementId,
      buildings,
      serverId: g.s?.id ?? null,
      serverName: g.s?.name ?? null,
      soloSaveState: g.soloSaveState ?? null,
      slotKeys,
      hasSlotSave: slotKeys.some((k) => k.endsWith(".robrun.save")),
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), buildings: [], wallet: { cash: 0, deposit: 0 } }));
}

/** 隔离单机页 GM runCommand 包装（仅 setup）。 */
export async function soloGmRun(page, id) {
  const res = await soloBackendGm(page, "runCommand", [id]);
  return { ok: res?.ok === true, data: res?.data ?? null, error: res?.error ?? null, id };
}

/** 在洗钱台/建筑旁（运行时目标 + 站位解析；失败回退 resolveStand）。 */
export async function standAtOwnBuilding(page) {
  const target = await readOwnBuildingTarget(page);
  if (!target?.ok || !target.target) return { ok: false, stage: "target", reason: `no-building-target:${target?.reason ?? "unknown"}`, target };
  let stand = await prepareCityLootStand(page, target.target, { distance: 1.3, requireMenu: false, timeoutMs: 8_000 })
    .catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  let via = "prepareCityLootStand";
  if (!stand.ok) {
    const rs = await resolveStand(page, { id: target.target.id, x: target.target.x, z: target.target.z, radius: 3.0, y: target.target.y ?? 0.2 }, {
      dists: [1.4, 1.8], maxDy: 2.0, degOffsets: [0, 30, -30, 60, -60, 120, -120, 180],
    }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
    stand = rs;
    via = "resolveStand-fallback";
  }
  const actual = stand.ok === true;
  return { ok: actual, via, target: { buildingUid: target.buildingUid, benchUid: target.benchUid, item: target.buildingItem, targetId: target.target.id, targetKind: target.target.kind, x: target.target.x, z: target.target.z }, stand, reason: actual ? null : `stand-failed:${stand.reason ?? "unknown"}` };
}

/**
 * 构造单机洗钱台可观察状态（隔离 solo slot）：GM deposit/cash/rent1 → 进自有据点 → 站位 → base.deposit → base.launder → base.launderActive →
 * GM h1 推进洗钱 → 轮询 clean>0/dirty 减少；返回 uid/benchUid/settlementId/steps/state。
 */
export async function setupSoloLaunder(page, { testInfo = null, depositAmount = 5000, launderAmount = 3600, advanceHours = 1 } = {}) {
  const out = { ok: false, stage: "init", reason: null, phases: [], uid: null, benchUid: null, settlementId: null, stand: null, before: null, after: null };
  const rec = (name, ok, detail = null) => { out.phases.push({ name, ok: Boolean(ok), detail }); };
  const st0 = await readLaunderState(page);
  if (!st0.ok) { out.reason = "state-unreadable"; return out; }
  if (st0.remote) { out.reason = "not-solo-page"; return out; }
  const gm = [];
  for (const id of ["deposit", "cash", "rent1"]) {
    let r = await soloGmRun(page, id);
    gm.push({ id, ok: r.ok, data: r.data, error: r.error });
    if (!r.ok && (id === "rent1")) {
      const prep = await soloGmRun(page, "base_prepare_rentals");
      gm.push({ id: "base_prepare_rentals", ok: prep.ok, error: prep.error });
      r = await soloGmRun(page, "rent1");
      gm.push({ id: "rent1(重试)", ok: r.ok, data: r.data, error: r.error });
    }
  }
  out.gm = gm;
  let st = await readLaunderState(page);
  rec("GM deposit/cash/rent1", st.bankOpen === true && Boolean(st.settlementId) && (st.buildings ?? []).length > 0, { bankOpen: st.bankOpen, settlementId: st.settlementId, buildings: (st.buildings ?? []).length, gm });
  if (!st.settlementId || !(st.buildings ?? []).length) { out.stage = "state"; out.reason = `plot-or-building-missing(settlementId=${st.settlementId ?? "无"} buildings=${(st.buildings ?? []).length} gm=${JSON.stringify(gm)})`; return out; }
  const b = (st.buildings ?? []).find((x) => (x.benches ?? []).some((bb) => bb.item === "bench_launder")) ?? null;
  const bench = b ? (b.benches ?? []).find((bb) => bb.item === "bench_launder") : null;
  if (!b || !bench?.uid) { out.stage = "state"; out.reason = "bench-launder-missing"; return out; }
  out.uid = b.uid; out.benchUid = bench.uid; out.settlementId = st.settlementId;
  rec("定位自有建筑与洗钱台", true, { uid: b.uid, item: b.item, benchUid: bench.uid, cashCap: null });

  const tr = await soloTravelToSettlement(page, st.settlementId, { reason: "ROW-316:settlement" });
  if (!tr.ok) { out.stage = "scene"; out.reason = `travel-settlement-failed:${tr.reason ?? "unknown"}`; return out; }
  await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
  const stand = await standAtOwnBuilding(page);
  out.stand = { ok: stand.ok, via: stand.via ?? null, target: stand.target ?? null, reason: stand.reason ?? null };
  if (!stand.ok) { out.stage = "input"; out.reason = `stand-failed:${stand.reason ?? "unknown"}`; return out; }

  const e0 = await readLaunderState(page);
  const b0 = (e0.buildings ?? []).find((x) => x.uid === out.uid) ?? null;
  const dep = await actGame(page, "base.deposit", { uid: out.uid, amount: depositAmount });
  const depHit = await pollUntil(() => readLaunderState(page), (s) => {
    const cur = (s?.buildings ?? []).find((x) => x.uid === out.uid);
    return Boolean(cur && cur.cash >= (b0?.cash ?? 0) + depositAmount - 1);
  }, { timeoutMs: 4_500, pollMs: 160, label: "base-deposit", log: false });
  rec(`base.deposit ${depositAmount}`, dep.ok && depHit.ok === true, { ret: dep.ret, error: dep.error, beforeCash: e0.wallet.cash, afterCash: (depHit.value ?? await readLaunderState(page)).wallet.cash });
  if (!dep.ok || !depHit.ok) { out.stage = "input"; out.reason = `base-deposit-failed:${dep.ret ?? dep.error ?? "not-applied"}`; out.before = await readLaunderState(page); return out; }

  const e1 = await readLaunderState(page);
  const b1 = (e1.buildings ?? []).find((x) => x.uid === out.uid) ?? null;
  const lau = await actGame(page, "base.launder", { uid: out.uid, bench: out.benchUid, amount: launderAmount });
  const lauHit = await pollUntil(() => readLaunderState(page), (s) => {
    const cur = (s?.buildings ?? []).find((x) => x.uid === out.uid);
    const bk = cur ? (cur.benches ?? []).find((bb) => bb.uid === out.benchUid) : null;
    return Boolean(bk && bk.dirty >= launderAmount && cur.cash <= (b1?.cash ?? 0) - launderAmount + 1);
  }, { timeoutMs: 4_500, pollMs: 160, label: "base-launder", log: false });
  rec(`base.launder ${launderAmount}`, lau.ok && lauHit.ok === true, { ret: lau.ret, error: lau.error });
  if (!lau.ok || !lauHit.ok) { out.stage = "input"; out.reason = `base-launder-failed:${lau.ret ?? lau.error ?? "not-applied"}`; out.before = await readLaunderState(page); return out; }

  const act = await actGame(page, "base.launderActive", { uid: out.uid, bench: out.benchUid, active: true });
  const actHit = await pollUntil(() => readLaunderState(page), (s) => {
    const cur = (s?.buildings ?? []).find((x) => x.uid === out.uid);
    const bk = cur ? (cur.benches ?? []).find((bb) => bb.uid === out.benchUid) : null;
    return Boolean(bk && bk.active === true);
  }, { timeoutMs: 3_500, pollMs: 160, label: "base-launder-active", log: false });
  rec("base.launderActive true", act.ok && actHit.ok === true, { ret: act.ret, error: act.error });
  if (!act.ok || !actHit.ok) { out.stage = "input"; out.reason = `base-launder-active-failed:${act.ret ?? act.error ?? "not-applied"}`; out.before = await readLaunderState(page); return out; }

  const adv = [];
  for (let i = 0; i < 3; i += 1) {
    const hr = await soloGmRun(page, `h${advanceHours}`);
    adv.push({ id: `h${advanceHours}`, ok: hr.ok, data: hr.data, error: hr.error });
    if (!hr.ok) break;
    const hit = await pollUntil(() => readLaunderState(page), (s) => {
      const cur = (s?.buildings ?? []).find((x) => x.uid === out.uid);
      const bk = cur ? (cur.benches ?? []).find((bb) => bb.uid === out.benchUid) : null;
      return Boolean(bk && (bk.clean > 0 || (bk.dirty < launderAmount && bk.dirty >= 0)));
    }, { timeoutMs: 6_000, pollMs: 250, label: "launder-advance", log: false });
    if (hit.ok) break;
  }
  out.advance = adv;
  const after = await readLaunderState(page);
  const ab = (after.buildings ?? []).find((x) => x.uid === out.uid) ?? null;
  const abench = ab ? (ab.benches ?? []).find((bb) => bb.uid === out.benchUid) : null;
  out.before = after;
  rec("GM h1 推进洗钱（clean>0 或 dirty 减少）", Boolean(abench && (abench.clean > 0 || abench.dirty < launderAmount)), { advance: adv, bench: abench });
  if (!abench) { out.stage = "state"; out.reason = "bench-missing-after-advance"; return out; }
  if (!(abench.clean > 0 || (abench.active === true && abench.dirty > 0))) { out.stage = "state"; out.reason = `no-observable-state(dirty=${abench.dirty} clean=${abench.clean} active=${abench.active})`; return out; }
  out.after = after;
  out.ok = true; out.stage = "done"; out.reason = null;
  return out;
}

/** 落盘单机存档并回读（g.save 产品方法 + soloSaveState/slot keys）。 */
export async function flushSoloSave(page) {
  const r = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    if (!g || typeof g.save !== "function") return { ok: false, reason: "no-save-fn", state: null };
    let ok = false;
    try { ok = g.save() === true; } catch (e) { return { ok: false, reason: String(e && e.message ? e.message : e).slice(0, 140), state: g.soloSaveState ?? null }; }
    return { ok: Boolean(ok), state: g.soloSaveState ?? null, reason: null };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), state: null }));
  await page.waitForTimeout(220);
  return r;
}

/** 单机刷新：page.reload → 等本地启动主菜单 → 真实点击「出发」→ showHome（map）→ soloTravelTo(settlementId) → 读状态。 */
export async function reloadSoloResumeSettlement(page, { settlementId, testInfo = null, timeoutMs = 60_000 } = {}) {
  const out = { ok: false, stage: "reload", reason: null, reloadError: null, boot: null, runClick: null, homePanels: null, travel: null, state: null };
  try { await page.reload({ waitUntil: "commit", timeout: 45_000 }); } catch (e) { out.reloadError = String(e?.message ?? e).slice(0, 160); out.reason = `reload-failed:${out.reloadError}`; return out; }
  const boot = await pollUntil(() => readSoloState(page), (s) => Boolean(s?.hasGame && s?.panels?.includes("mainMenu")), { timeoutMs, pollMs: 350, label: "solo-boot-menu", log: false });
  const bootState = boot.value ?? await readSoloState(page);
  out.boot = { ok: boot.ok === true, hasGame: bootState?.hasGame === true, panels: bootState?.panels ?? [], locId: bootState?.locId ?? null, ms: boot.ms ?? null };
  if (!boot.ok) { out.stage = "boot"; out.reason = `solo-boot-menu-not-ready(panels=${(bootState?.panels ?? []).join("/") || "无"} hasGame=${bootState?.hasGame ?? false})`; return out; }
  let runError = null;
  try {
    const btn = page.locator('#ui .panel[data-panel="mainMenu"] .rn-pc-main-menu-run-btn').first();
    await btn.waitFor({ state: "visible", timeout: 6_000 });
    await btn.click({ timeout: 5_000 });
  } catch (e) { runError = String(e?.message ?? e).slice(0, 160); }
  out.runClick = { ok: !runError, reason: runError };
  if (runError) { out.stage = "click"; out.reason = `main-menu-run-click-failed:${runError}`; return out; }
  const home = await pollUntil(() => readSoloState(page), (s) => Boolean(s?.hasGame && ((s?.panels ?? []).length > 0 || s?.locId)), { timeoutMs: 25_000, pollMs: 300, label: "solo-after-run", log: false });
  const homeState = home.value ?? await readSoloState(page);
  out.homePanels = { ok: home.ok === true, panels: homeState?.panels ?? [], locId: homeState?.locId ?? null };
  if (!home.ok) { out.stage = "home"; out.reason = `after-run-no-screen(panels=${(homeState?.panels ?? []).join("/") || "无"} loc=${homeState?.locId ?? "无"})`; return out; }
  await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
  let cur = await readSoloState(page);
  if (!settleLocMatch(cur?.locId, settlementId)) {
    const travel = await soloTravelToSettlement(page, settlementId, { reason: "ROW-316:after-reload" });
    out.travel = { ok: travel.ok === true, reason: travel.reason ?? null };
    if (!travel.ok) { out.stage = "travel"; out.reason = `travel-settlement-failed:${travel.reason ?? "unknown"}`; out.state = await readLaunderState(page); return out; }
    cur = await readSoloState(page);
  } else {
    out.travel = { ok: true, already: true, reason: null };
  }
  await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
  const sceneReady = async () => {
    const first = await readLaunderState(page);
    if (!first?.ok || !settleLocMatch(first.locId, settlementId) || first.loadingVisible === true || first.playerReady !== true) return null;
    await page.waitForTimeout(300);
    const second = await readLaunderState(page);
    return second?.ok && settleLocMatch(second.locId, settlementId) && second.loadingVisible !== true && second.playerReady === true ? second : null;
  };
  const ready = await pollUntil(sceneReady, (s) => Boolean(s), { timeoutMs: 45_000, pollMs: 250, label: "ROW-316:after-reload-scene", log: false });
  const st = ready.value ?? await readLaunderState(page);
  out.state = st;
  const inScene = ready.ok === true && st.ok && settleLocMatch(st.locId, settlementId) && st.loadingVisible !== true;
  out.ok = inScene;
  out.stage = inScene ? "done" : "scene";
  out.reason = inScene ? null : `after-reload-not-in-settlement(loc=${st.locId ?? "无"} loading=${st.loadingVisible ?? "无"})`;
  return out;
}

/** 对比刷新前后洗钱台与余额（记录型；返回差异字段与 persisted 判定）。 */
export function compareLaunderStates(before, after, { uid = null, benchUid = null } = {}) {
  const pick = (s) => {
    const b = (s?.buildings ?? []).find((x) => (uid && x.uid === uid) ?? (x.benches ?? []).some((bb) => bb.item === "bench_launder")) ?? null;
    const bk = b ? ((benchUid ? (b.benches ?? []).find((bb) => bb.uid === benchUid) : null) ?? (b.benches ?? []).find((bb) => bb.item === "bench_launder")) : null;
    return { building: b, bench: bk };
  };
  const b1 = pick(before); const b2 = pick(after);
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  const fields = {
    buildingCash: { before: n(b1.building?.cash), after: n(b2.building?.cash) },
    dirty: { before: n(b1.bench?.dirty), after: n(b2.bench?.dirty) },
    clean: { before: n(b1.bench?.clean), after: n(b2.bench?.clean) },
    active: { before: b1.bench?.active === true, after: b2.bench?.active === true },
    cash: { before: n(before?.wallet?.cash), after: n(after?.wallet?.cash) },
    deposit: { before: n(before?.wallet?.deposit), after: n(after?.wallet?.deposit) },
    bankOpen: { before: before?.bankOpen === true, after: after?.bankOpen === true },
  };
  const diff = {};
  for (const [k, v] of Object.entries(fields)) {
    if (typeof v.before === "boolean" || typeof v.after === "boolean") diff[k] = { ...v, same: v.before === v.after };
    else diff[k] = { ...v, delta: v.before !== null && v.after !== null ? v.after - v.before : null, same: v.before === v.after };
  }
  const benchPresentAfter = Boolean(b2.bench);
  const buildingPresentAfter = Boolean(b2.building);
  const dirtyOrCleanKept = benchPresentAfter && ((n(b2.bench?.dirty) ?? 0) + (n(b2.bench?.clean) ?? 0) > 0 || (b1.bench?.dirty === 0 && b1.bench?.clean > 0 && n(b2.bench?.clean) !== null));
  return {
    before: { building: b1.building ?? null, bench: b1.bench ?? null, wallet: before?.wallet ?? null, bankOpen: before?.bankOpen === true, locId: before?.locId ?? null, serverId: before?.serverId ?? null },
    after: { building: b2.building ?? null, bench: b2.bench ?? null, wallet: after?.wallet ?? null, bankOpen: after?.bankOpen === true, locId: after?.locId ?? null, serverId: after?.serverId ?? null },
    fields, diff,
    persisted: { buildingPresentAfter, benchPresentAfter, dirtyOrCleanKept, activeKept: fields.active.before === fields.active.after, depositSame: diff.deposit.same, bankOpenSame: diff.bankOpen.same, sameServer: before?.serverId === after?.serverId },
  };
}

export default {
  readLaunderState,
  soloGmRun,
  standAtOwnBuilding,
  setupSoloLaunder,
  flushSoloSave,
  reloadSoloResumeSettlement,
  compareLaunderStates,
};
