/**
 * g6-dev-g6-05（ROW-345）专属 flow：火烈鸟礁 exit_w 选择「前往迈阿密海滨特区」→ 读条/加载 → 到达迈阿密并记录实际落点。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - motel exit_w：`core/locations/motelV2.ts:139-142`「跨海港口大桥」；菜单 `core/systems/drops.ts:852-889 registerInteraction("exit")`：
 *   isMotel title=it.data.name||label，options=[use「打开全局地图」, id=roam「前往迈阿密海滨特区」]；读条 `EXIT_CONFIG.castSec=1.5`、hold=true、canMove=true；
 *   done 对 motel+option=roam 调 `g.act("travel.go",{id:"roam"})`（drops.ts:882-885）。
 * - travel.go：`core/systems/travel.ts:145-190` → destination roam（`core/locations/miami.ts:24-35`）pick=`enterCity(g,"civilian",MIAMI_ID)`；
 *   `core/systems/city/index.ts:466-486` 随机 `pickMiamiEntry(g.rng)` 从 16 组 `miami_enter_*`（`core/data/cityMaps.ts:10-30,74-81`）选组并置身份 civilian；
 *   `core/locations/worldOpening.ts:11-20` 步行玩家落位沿人行道侧横移（约 2.6–4.2m）→ 不预设入口组/坐标。
 * - 落点片区：`loc.def.mapDistricts` 8 个锚点（`miami-gameplay.gen.json`；`ui/panels/map.ts:427`）；入口组片区名映射见 cityMaps.ts MIAMI_ENTRIES。
 * - 加载/切换：`main.ts` `[data-rn-component="loading-screen"]`；联机 handoff outbox（`net/host.ts:1413-1418`）；`waitPendingClear` 清 pending。
 *
 * 只读状态 + 真实输入（guard.act 按住交互键）；TP 仅作 exit_w 站位 setup（b00-dev-b00-03 findExitStand → tpToPoint → faceTarget）。
 */
import { pollUntil } from "./poll.mjs";
import { act } from "./guard.mjs";
import { waitPendingClear } from "./pending.mjs";
import {
  EXIT_ID, readEscapeState, readInteractKey, waitCastStarted, waitForLocId, closeResidualPanels,
} from "./b00-dev-b00-03.mjs";
import {
  analyzeExitMenu, prepareWalkAtMotelExit, waitMotelExitMenu, selectMenuOption,
} from "./g6-dev-g6-01.mjs";
import { exitVehicle } from "./vehicle-case.mjs";

export { EXIT_ID, readEscapeState };

/** 入口组 → 片区名称（cityMaps.ts:10-27 MIAMI_ENTRIES；用于按实际落点入口组归属记录片区）。 */
export const MIAMI_ENTRY_LABELS = Object.freeze({
  hotel: "海湾酒店街", brickell: "布里克尔金融区", havana: "小哈瓦那", beach: "海岬沙滩",
  port: "北港码头", coast: "北海岸大道", midtown: "东中商业大道", park: "东岸海滨公园",
  starbay: "星湾豪宅区", mall: "中北购物广场", station: "中央车站街区", gallery: "佩拉尔塔艺术区",
  bank: "比斯坎金融南街", garden: "珊瑚阁花园", hospital: "海湾南街区", golf: "南湾高尔夫街区",
});

/** 分析 motel exit 世界菜单的 roam 项（title/option 文本与 blocked/targetId）。 */
export function analyzeMotelRoamMenu(menu, { exitId = EXIT_ID } = {}) {
  return analyzeExitMenu(menu, { exitId, inCar: false });
}

/**
 * 站到 motel exit_w → 等菜单（use 打开全局地图 + roam 前往迈阿密海滨特区 均非 blocked）→ 真实滚轮选中 roam。
 * 返回 { ok, stage, reason, prep, menu, selection, state }；未按 E，不改变场景。
 */
export async function prepareRoamSelection(page, { testInfo = null, reason = "ROW-345-roam", exitId = EXIT_ID } = {}) {
  const prep = await prepareWalkAtMotelExit(page, { testInfo, exitId, reason }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140) }));
  if (!prep.ok) return { ok: false, stage: prep.stage === "exit-inter" ? "state" : "input", reason: prep.reason ?? "stand-failed", prep, menu: null, selection: null, state: await readEscapeState(page) };
  const menu = await waitMotelExitMenu(page, { exitId, inCar: false, timeoutMs: 8_000 });
  const menuState = menu.state ?? (await readEscapeState(page));
  if (!menu.ok) return { ok: false, stage: "input", reason: `menu-not-ready:${menu.reason ?? menu.analysis?.roam?.blocked ?? "unknown"}`, prep, menu: { ...menu, state: menuState }, selection: null, state: await readEscapeState(page) };
  const selection = await selectMenuOption(page, (o) => o.id === "roam" && /前往迈阿密海滨特区/.test(String(o?.text ?? "")));
  const stateAfter = await readEscapeState(page);
  if (!selection.ok) return { ok: false, stage: "input", reason: `select-roam-failed:${selection.reason ?? "unknown"}`, prep, menu: { ...menu, state: menuState }, selection, state: stateAfter };
  return { ok: true, stage: "ready", reason: null, prep, menu: { ...menu, state: menuState }, selection, state: stateAfter };
}

/**
 * 已选中 roam 后：真实按住交互键完成 1.5s 读条 → 观测 loading/导航 → 到达迈阿密（locId=roam、loading 隐藏、pending 清）。
 * 返回 cast/loading/nav/arrival 明细；不修改产品状态。
 */
export async function holdRoamExitAndObserve(page, {
  testInfo = null, reason = "ROW-345-roam-cast", exitId = EXIT_ID, timeoutMs = 12_000, onCastMid = null,
} = {}) {
  const key = await readInteractKey(page);
  const before = await readEscapeState(page, { exitId });
  let navCount = 0;
  const navUrls = [];
  const onNav = (frame) => {
    try {
      if (frame !== page.mainFrame()) return;
      navCount += 1;
      if (navUrls.length < 6) navUrls.push(String(frame.url() || "").split(/[?#]/, 1)[0]);
    } catch { /* ignore */ }
  };
  page.on("framenavigated", onNav);
  let castStarted = false;
  let castItId = null;
  let castDuration = null;
  let lastT = 0;
  let castCompleted = false;
  let loadingSeen = false;
  let loadingSamples = 0;
  let midFired = false;
  const actionSamples = [];
  let error = null;
  try {
    await act(page, async () => {
      await page.keyboard.down(key).catch(() => undefined);
      try {
        const t0 = Date.now();
        while (Date.now() - t0 < timeoutMs) {
          const s = await readEscapeState(page, { exitId });
          if (!s) { await page.waitForTimeout(100).catch(() => undefined); continue; }
          if (s.loadingVisible) { loadingSeen = true; loadingSamples += 1; }
          if (s.action && s.action.itId === exitId) {
            castStarted = true;
            castItId = s.action.itId ?? null;
            castDuration = Number(s.action.dur) || castDuration;
            lastT = Math.max(lastT, Number(s.action.t) || 0);
            if (actionSamples.length < 8) actionSamples.push({ t: Number(s.action.t) || 0, dur: Number(s.action.dur) || 0, label: s.action.label ?? "" });
            if (!midFired && lastT >= 0.22 && typeof onCastMid === "function") {
              midFired = true;
              await onCastMid({ t: lastT, dur: castDuration, action: s.action }).catch(() => undefined);
            }
          } else if (castStarted && !s.action) {
            castCompleted = true;
          }
          if (s.hasLoc && s.locId && s.locId !== (before?.locId ?? "motel")) break;
          if (navCount > 0 && (s.loadingVisible || !s.hasLoc || s.locId !== (before?.locId ?? "motel"))) break;
          await page.waitForTimeout(80).catch(() => undefined);
        }
      } finally {
        await page.keyboard.up(key).catch(() => undefined);
      }
    }, { allowPromptMenu: true, aliveProbe: false, testInfo, reason });
  } catch (err) {
    error = String(err?.message ?? err).slice(0, 160);
  }
  const arrived = castStarted || loadingSeen || navCount > 0
    ? await waitForLocId(page, "roam", { timeoutMs: 120_000, pollMs: 500 }).catch((e) => ({ ok: false, state: null, reason: String(e?.message ?? e).slice(0, 120), ms: 0 }))
    : { ok: false, state: null, reason: "cast-not-started", ms: 0 };
  let pending = null;
  let readyState = arrived.state ?? (await readEscapeState(page));
  if (arrived.ok) {
    pending = await waitPendingClear(page, { testInfo, reason: `${reason}-pending` }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 100) }));
    const ready = await pollUntil(() => readEscapeState(page),
      (s) => Boolean(s?.hasLoc && s.locId === "roam" && s.player && s.loadingVisible === false),
      { timeoutMs: 45_000, pollMs: 400, label: "g6-046-roam-ready", log: false });
    readyState = ready.value ?? ready.last ?? (await readEscapeState(page));
  }
  page.off("framenavigated", onNav);
  const arrivedOk = Boolean(arrived.ok && readyState?.hasLoc && readyState?.locId === "roam" && readyState?.player && readyState?.loadingVisible === false && pending?.ok !== false);
  return {
    ok: arrivedOk,
    reason: arrivedOk ? null : (error ?? arrived.reason ?? (pending && pending.ok === false ? `pending-failed:${pending.reason ?? pending.error ?? "unknown"}` : null) ?? `arrive-failed:loc=${readyState?.locId ?? "null"}`),
    key, castStarted, castItId, castDuration, lastT, castCompleted,
    loadingSeen, loadingSamples, navCount, navUrls, actionSamples,
    transitionObserved: Boolean(castCompleted || loadingSeen || navCount > 0),
    before: before ? { locId: before.locId, locKind: before.locKind, identity: before.identity, stats: before.stats, action: before.action } : null,
    arrival: { ok: arrived.ok, ms: arrived.ms ?? null, reason: arrived.reason ?? null, pendingOk: pending?.ok ?? null },
    after: { locId: readyState?.locId ?? null, locKind: readyState?.locKind ?? null, locName: readyState?.locName ?? null, loadingVisible: readyState?.loadingVisible ?? null, identity: readyState?.identity ?? null, panels: readyState?.panels ?? [], stats: readyState?.stats ?? null },
  };
}

/**
 * 到达迈阿密后只读记录实际落点：位置/身份/inCar/zone、最近 miami_enter_* 入口组（含距离，不预设组）、
 * 入口组片区名映射、最近 mapDistricts 片区锚点、加载状态与统计。
 */
export async function readMiamiLanding(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const l = g?.loc ?? null;
    const pl = l?.player ?? null;
    if (!l || !pl) return { ok: false, reason: "no-scene" };
    const def = l.def ?? {};
    const labels = {
      hotel: "海湾酒店街", brickell: "布里克尔金融区", havana: "小哈瓦那", beach: "海岬沙滩",
      port: "北港码头", coast: "北海岸大道", midtown: "东中商业大道", park: "东岸海滨公园",
      starbay: "星湾豪宅区", mall: "中北购物广场", station: "中央车站街区", gallery: "佩拉尔塔艺术区",
      bank: "比斯坎金融南街", garden: "珊瑚阁花园", hospital: "海湾南街区", golf: "南湾高尔夫街区",
    };
    const x = Number(pl.x);
    const z = Number(pl.z);
    // 1) 最近 miami_enter_* 入口组（组键 miami_enter_<key> 或槽位 miami_enter_<key>_<n> 归一）
    let best = null;
    const spawns = def.spawns ?? {};
    for (const [key, pts] of Object.entries(spawns)) {
      const m = /^miami_enter_([a-z]+)(?:_(\d+))?$/.exec(key);
      if (!m || !Array.isArray(pts)) continue;
      const groupKey = m[1];
      for (const p of pts) {
        if (!p || !Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.z))) continue;
        const dist = Math.hypot(Number(p.x) - x, Number(p.z) - z);
        if (!best || dist < best.dist) {
          best = {
            group: `miami_enter_${groupKey}`, groupKey, slotName: key, label: labels[groupKey] ?? null,
            spawnX: Number(p.x), spawnZ: Number(p.z), dist: +dist.toFixed(2),
          };
        }
      }
    }
    // 2) 最近 mapDistricts 片区锚点
    let district = null;
    for (const d of (Array.isArray(def.mapDistricts) ? def.mapDistricts : [])) {
      if (!d || !Number.isFinite(Number(d.x)) || !Number.isFinite(Number(d.z))) continue;
      const dist = Math.hypot(Number(d.x) - x, Number(d.z) - z);
      if (!district || dist < district.dist) district = { name: d.name ?? null, x: Number(d.x), z: Number(d.z), dist: +dist.toFixed(2) };
    }
    let zone = null;
    try {
      const zz = typeof l.zoneAt === "function" ? l.zoneAt(x, z, "safe") : null;
      if (zz) zone = { id: zz.id ?? null, name: zz.name ?? null, kind: zz.kind ?? null };
    } catch { zone = null; }
    const loadEl = document.querySelector('[data-rn-component="loading-screen"], .loading-screen');
    const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && getComputedStyle(loadEl).display !== "none" && getComputedStyle(loadEl).visibility !== "hidden");
    const v = pl.vehicle ?? null;
    const seatSpawn = g?.seat?.sys?.party?.citySpawn ?? g?.seat?.sys?.citySpawn ?? null;
    return {
      ok: true,
      locId: def.id ?? null, locKind: def.kind ?? null, locName: def.name ?? null,
      identity: g?.p?.identity ?? null,
      loadingVisible,
      player: {
        x: +x.toFixed(2), y: +Number(pl.y).toFixed(2), z: +z.toFixed(2),
        yaw: Number.isFinite(Number(pl.yaw)) ? +Number(pl.yaw).toFixed(3) : null,
        inCar: Boolean(v), grounded: pl.grounded ?? null, swimming: pl.swimming === true,
        vehicle: v ? { id: v.id ?? null, defId: v.def?.id ?? null, owner: v.owner ?? null, uid: v.uid ?? null, driverIsPlayer: v.driver === pl } : null,
      },
      zone,
      entryGroup: best,
      entryGroupSource: best ? "nearest-spawn-point" : "no-miami_enter_spawns",
      seatCitySpawn: typeof seatSpawn === "string" ? seatSpawn : null,
      district,
      entryDistrictLabel: best?.label ?? null,
      mapDistrictCount: Array.isArray(def.mapDistricts) ? def.mapDistricts.length : 0,
      stats: { visit_city: g?.p?.stats?.visit_city ?? 0, escapes: g?.p?.stats?.escapes ?? 0 },
      guideDone: Array.isArray(g?.profile?.sys?.guide?.done) ? g.profile.sys.guide.done.slice(-12) : [],
      vehicleUid: g?.p?.vehicleUid ?? null,
      walkIntoMotel: g?.p?.walkIntoMotel === true,
    };
  }).catch((e) => ({ ok: false, reason: `eval-error:${String(e?.message ?? e).slice(0, 120)}` }));
}

/** 收尾：若在车长按 E 下车 + 关闭残留面板（幂等）。 */
export async function exitVehicleIfAny(page, { testInfo = null, reason = "ROW-345-cleanup" } = {}) {
  const st = await readEscapeState(page).catch(() => null);
  let exitResult = { ok: true, already: true };
  if (st?.player?.inCar) {
    exitResult = await exitVehicle(page, { holdMs: 1300 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
    const wait = await pollUntil(() => readEscapeState(page), (s) => Boolean(s?.hasLoc && s.player && !s.player.inCar), { timeoutMs: 6_000, pollMs: 150, label: "g6-045-exit-vehicle", log: false });
    exitResult = { ...exitResult, ok: Boolean(exitResult.ok !== false && wait.ok), inCarAfter: !wait.ok };
  }
  const panels = await closeResidualPanels(page).catch(() => null);
  return { ok: exitResult.ok !== false, exitResult, panels };
}

export default {
  MIAMI_ENTRY_LABELS, analyzeMotelRoamMenu, prepareRoamSelection, holdRoamExitAndObserve,
  readMiamiLanding, exitVehicleIfAny,
};
