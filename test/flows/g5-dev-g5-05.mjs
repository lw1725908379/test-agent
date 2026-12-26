/**
 * g5-dev-g5-05：ROW-315（旧存档车辆加载后四轮可见）专属能力 flow（DEV-G5-05 独占）。
 *
 * 产品源码（D:\codes\redname @ 47d35716ec，只读）：
 *   - 旧存档车轮槽位：`core/data/vehicleShotParts.ts:1-16`（SHOT_PARTS 0–16；注释「Old saves used slots 17–20 for wheels; leave those slots reserved.」；
 *     `WHEEL_SURFACE=31` 轮胎表面占共享格且总挡弹；`shotPartLevel(mask,part)` 按 SHOT_PARTS 权重取位，保留位 17–20 不影响现有部件）；
 *     `core/world/vehiclePanels.ts:12-48`（`bodyWear` 对 `wheel_*` 恒 0；`SHOT_PANEL_DAMAGE/COLLISION_PANEL_DAMAGE` 当前均 false）；
 *     `render/vehiclePanelDamage.ts:37-48`（showPanelDamage 只遍历 SHOT_PARTS，不处理 wheel_*）；
 *     `render/actors.ts:4901-4935 makeVeh`（root.name=`veh<id>`、root.userData.vehModel=model）、`:5062-5110 attachVeh`（VEH_NODES.wheels = wheel_fl/fr/rl/rr 全部绑定 spinner）、
 *     `:5145-5190 stepVehicleParts`（panelMask/shotMask 受开关门控为 0）。
 *   - 存档/召回：`core/systems/garage.ts:171-209,470-520 spawnOwnedVehicle`（用 OwnedVehicle 的 hp/panelDamage/shotDamage 生成实体，缺省 0）；
 *     `:1477-1478`（召回保存/清零）；`flows/g2-dev-g2-04.mjs#ensureOwnedRentalLive`（产品停车终端 summon/rent，不 GM 刷车）；
 *     `flows/g2-dev-g2-06.mjs#standInFrontOfVehicle`（车头站位 precheckStandPoint+tpToPoint+faceTarget）、`readPanelDamageSwitches`。
 *   - 续档：`flows/start.mjs#waitSceneReady` + `flows/pending.mjs#waitPendingClear`（page.reload 后恢复 scene）。
 *
 * 约束：只读产品状态与渲染场景图（window.__view.scene 的 vehModel 根与 wheel_* 节点）；不写死坐标；不 GM 刷车；不改背包/现金/身份。
 */
import { pollUntil } from "./poll.mjs";
import { waitSceneReady } from "./start.mjs";
import { waitPendingClear } from "./pending.mjs";
import { ensureOwnedRentalLive } from "./g2-dev-g2-04.mjs";
import { listCityLootTargets, prepareCityLootStand } from "./loot-interact.mjs";
import { standInFrontOfVehicle, readPanelDamageSwitches } from "./g2-dev-g2-06.mjs";

export const WHEEL_NODE_NAMES = ["wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr"];

/** 读名下车辆记录 + 场景内 live 实体 + 部件开关（只读；不返回凭据）。 */
export function readVehicleLegacyState(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const loc = g?.loc ?? null;
    const pl = loc?.player ?? null;
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
    const owned = (g?.p?.vehicles ?? []).map((o) => ({
      uid: o.uid ?? null, def: o.def ?? null, rental: o.rental === true,
      hp: num(o.hp), panelDamage: num(o.panelDamage), shotDamage: num(o.shotDamage),
      parked: o.parked ? { location: o.parked.location ?? null, key: o.parked.key ?? null } : null,
    }));
    const live = (loc?.vehicles ?? []).map((v) => ({
      id: v.id ?? null, uid: v.uid ?? null, defId: v.def?.id ?? null, name: v.def?.name ?? null, model: v.def?.model ?? null,
      owner: v.owner ?? null, x: num(v.x), y: num(v.y), z: num(v.z), yaw: num(v.yaw),
      hp: num(v.hp), panelDamage: num(v.panelDamage), shotDamage: num(v.shotDamage), destroyed: v.destroyed === true,
    }));
    const loadEl = document.querySelector('[data-rn-component="loading-screen"]');
    const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && getComputedStyle(loadEl).display !== "none" && getComputedStyle(loadEl).visibility !== "hidden");
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    const damagedOwned = owned.filter((o) => Number(o.shotDamage) > 0 || Number(o.panelDamage) > 0);
    const damagedLive = live.filter((v) => Number(v.shotDamage) > 0 || Number(v.panelDamage) > 0);
    return {
      ok: Boolean(g && loc && pl),
      locId: loc?.def?.id ?? null, locName: loc?.def?.name ?? null,
      href: String(location.href || ""),
      loadingVisible, panels,
      playerReady: Boolean(pl && Number.isFinite(Number(pl.x)) && Number.isFinite(Number(pl.z))),
      player: pl ? { x: num(pl.x), y: num(pl.y), z: num(pl.z), inVehicle: Boolean(pl.vehicle) } : null,
      owned, live, vehicleUid: g?.p?.vehicleUid ?? null,
      damagedOwnedCount: damagedOwned.length, damagedLiveCount: damagedLive.length,
      damagedOwned: damagedOwned.slice(0, 6), damagedLive: damagedLive.slice(0, 6),
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), owned: [], live: [], damagedOwnedCount: 0, damagedLiveCount: 0, locId: null }));
}

/** 读目标车辆渲染场景图：匹配最近 root(userData.vehModel)，核对 wheel_fl/fr/rl/rr 存在/可见（含祖先链）/世界坐标互异。 */
export function readVehicleWheelNodes(page, { x, z, uid = null } = {}) {
  return page.evaluate((cfg) => {
    const v = window.__view;
    const scene = v?.scene ?? null;
    if (!scene) return { ok: false, reason: "no-view-scene", wheels: [] };
    const names = ["wheel_fl", "wheel_fr", "wheel_rl", "wheel_rr"];
    const roots = [];
    try {
      scene.traverse((o) => {
        if (o && o.userData && typeof o.userData.vehModel === "string") roots.push(o);
      });
    } catch (e) {
      return { ok: false, reason: `traverse-error:${String(e && e.message ? e.message : e).slice(0, 120)}`, wheels: [] };
    }
    if (!roots.length) return { ok: false, reason: "no-veh-root", rootCount: 0, wheels: [] };
    const worldOf = (o) => {
      try { o.updateWorldMatrix(true, false); } catch { /* ignore */ }
      const e = o.matrixWorld && o.matrixWorld.elements ? o.matrixWorld.elements : null;
      if (!e) return null;
      return { x: Math.round(Number(e[12]) * 100) / 100, y: Math.round(Number(e[13]) * 100) / 100, z: Math.round(Number(e[14]) * 100) / 100 };
    };
    const visChain = (node, root) => {
      let p = node;
      let hiddenAt = null;
      while (p) {
        if (p.visible === false) { hiddenAt = p.name || "(unnamed)"; break; }
        if (p === root) break;
        p = p.parent;
      }
      return { visible: hiddenAt === null, hiddenAt };
    };
    let best = null;
    for (const root of roots) {
      const rp = worldOf(root);
      if (!rp) continue;
      const dist = Math.round(Math.hypot(rp.x - cfg.x, rp.z - cfg.z) * 100) / 100;
      if (!best || dist < best.dist) best = { root, rp, dist };
    }
    if (!best) return { ok: false, reason: "root-pos-unreadable", rootCount: roots.length, wheels: [] };
    const root = best.root;
    const model = String(root.userData.vehModel || "");
    const rootVis = visChain(root, root);
    const wheels = names.map((name) => {
      const n = root.getObjectByName(name);
      if (!n) return { name, present: false, visible: false, hiddenAt: "missing", world: null, rel: null };
      const w = worldOf(n);
      const chain = visChain(n, root);
      return {
        name, present: true,
        visibleSelf: n.visible !== false,
        visible: chain.visible && root.visible !== false,
        hiddenAt: chain.hiddenAt,
        world: w,
        rel: w ? { dx: Math.round((w.x - best.rp.x) * 100) / 100, dy: Math.round((w.y - best.rp.y) * 100) / 100, dz: Math.round((w.z - best.rp.z) * 100) / 100 } : null,
      };
    });
    const presentWheels = wheels.filter((w) => w.present && w.world);
    let pairwiseMin = null;
    for (let i = 0; i < presentWheels.length; i += 1) {
      for (let j = i + 1; j < presentWheels.length; j += 1) {
        const a = presentWheels[i].world;
        const b = presentWheels[j].world;
        const d = Math.round(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) * 100) / 100;
        if (pairwiseMin === null || d < pairwiseMin) pairwiseMin = d;
      }
    }
    const presentCount = wheels.filter((w) => w.present).length;
    const visibleCount = wheels.filter((w) => w.present && w.visible).length;
    const allDistinct = presentCount === 4 && pairwiseMin !== null && pairwiseMin > 0.2;
    return {
      ok: true,
      rootCount: roots.length,
      matched: best.dist <= 3.5,
      rootDistance: best.dist,
      root: { name: root.name || "", model, visible: rootVis.visible, hiddenAt: rootVis.hiddenAt, pos: best.rp },
      wheels,
      presentCount,
      visibleCount,
      pairwiseMin,
      allPresent: presentCount === 4,
      allVisible: visibleCount === 4,
      allDistinct,
    };
  }, { x, z, uid }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), wheels: [] }));
}

/** 轮询目标车辆四轮节点：根匹配 + 四轮存在 + 全部可见 + 坐标互异（模型加载时延 ≤timeoutMs）。 */
export async function waitVehicleWheelsVisible(page, { x, z, uid = null, timeoutMs = 15_000 } = {}) {
  const hit = await pollUntil(
    () => readVehicleWheelNodes(page, { x, z, uid }),
    (s) => Boolean(s?.ok && s.matched && s.allPresent && s.allVisible && s.allDistinct),
    { timeoutMs, pollMs: 300, label: "vehicle-wheels-visible", log: false },
  );
  const state = hit.value ?? hit.last ?? await readVehicleWheelNodes(page, { x, z, uid });
  return { ok: Boolean(hit.ok), state, ms: hit.ms, reason: hit.ok ? null : `wheels-not-visible(${state?.reason ?? `present=${state?.presentCount ?? 0} visible=${state?.visibleCount ?? 0} matched=${state?.matched}`})` };
}

/** 整页刷新（等价 F5）→ waitSceneReady(roam) → waitPendingClear → 读车辆状态（续档就绪）。 */
export async function reloadAndResumeRoam(page, { locId = "roam", testInfo = null, stableMs = 800 } = {}) {
  const t0 = Date.now();
  let reloadError = null;
  try { await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 }); } catch (e) { reloadError = String(e?.message ?? e).slice(0, 160); }
  let ready = { ready: false, reasons: ["reload-failed"] };
  if (!reloadError) {
    try { ready = await waitSceneReady(page, { locId, stableMs, testInfo, pollMs: 800 }); } catch (e) { ready = { ready: false, reasons: [`wait-error:${String(e?.message ?? e).slice(0, 120)}`] }; }
  }
  let pend = { ok: false, last: { reasons: ["scene-not-ready"] } };
  if (ready?.ready === true) pend = await waitPendingClear(page, { testInfo, reason: "ROW-315:after-reload" }).catch((e) => ({ ok: false, last: { reasons: [String(e?.message ?? e).slice(0, 120)] } }));
  const state = await readVehicleLegacyState(page);
  const ok = !reloadError && ready?.ready === true && pend?.ok !== false && state.locId === locId && state.loadingVisible !== true;
  return {
    ok, reloadError, reloadMs: Date.now() - t0,
    ready: { ready: ready?.ready === true, reasons: ready?.reasons ?? [], ms: ready?.ms ?? null },
    pending: { ok: pend?.ok !== false, reasons: pend?.last?.reasons ?? [] },
    state, reason: ok ? null : (reloadError ?? `scene-not-ready:${(ready?.reasons ?? []).join(",") || "unknown"}`),
  };
}

/** 用产品停车终端菜单（ctl.interact summon/rent）在指定终端召回/租车并轮询名下车辆 live。 */
async function ensureVehicleAtTerminal(page, target, { act = null, testInfo = null, timeoutMs = 12_000 } = {}) {
  const stand = await prepareCityLootStand(page, target, { distance: 1.3, timeoutMs: 5_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!stand.ok) return { ok: false, stage: "stand", reason: `parking-stand:${target.id}:${stand.reason ?? "failed"}`, target, stand };
  const options = await page.evaluate((id) => {
    const g = window.__game;
    const it = g?.loc?.getInter?.(id) ?? [...(g?.loc?.interById?.values?.() ?? [])].find((x) => x.id === id);
    const menu = it ? g.loc.menuOf(g.loc.player, it) : null;
    return menu ? menu.options.map((o) => ({ id: o.id, blocked: o.blocked ?? null })) : [];
  }, target.id).catch(() => []);
  const pick = ["summon", "rent"].map((id) => options.find((o) => o.id === id && !o.blocked)).find(Boolean);
  if (!pick) return { ok: false, stage: "menu", reason: `no-summon-or-rent-option:${target.id}:${JSON.stringify(options)}`, target, options };
  const invoke = () => page.evaluate(({ id, option }) => {
    const g = window.__game;
    try { const ret = g.act("ctl.interact", { menu: `inter:${id}`, option }); return { ok: ret == null, ret: ret == null ? null : String(ret).slice(0, 140) }; }
    catch (e) { return { ok: false, ret: String(e?.message ?? e).slice(0, 140) }; }
  }, { id: target.id, option: pick.id });
  let cmd = await (act ? act(page, invoke, { testInfo, reason: `ROW-315-terminal:${target.id}`, aliveProbe: false, allowPromptMenu: true }).then((r) => r?.out ?? r).catch((e) => ({ ok: false, ret: String(e?.message ?? e) })) : invoke());
  if (!cmd?.ok) cmd = await invoke();
  const hit = await pollUntil(async () => {
    const snapshot = await readVehicleLegacyState(page);
    const ownedUids = new Set((snapshot.owned ?? []).map((o) => o.uid));
    const live = (snapshot.live ?? []).find((v) => v.uid && ownedUids.has(v.uid) && !v.destroyed) ?? null;
    if (!live) {
      // 若产品弹出召回确认面板（后备箱/货物沉降确认），点确认按钮继续产品路径。
      await page.evaluate(() => {
        const panels = [...document.querySelectorAll('#ui .panel')].filter((e) => e.getClientRects().length > 0);
        const panel = panels.find((e) => (e.getAttribute("data-panel") || "").includes("vehicleSummonConfirm"));
        const btn = panel?.querySelector('button[data-action="confirm"], button');
        if (btn) btn.click();
      }).catch(() => undefined);
    }
    return { snapshot, live };
  }, (x) => Boolean(x?.live), { timeoutMs, pollMs: 280, label: `ROW-315-terminal-live:${target.id}`, log: false });
  const live = hit.value?.live ?? hit.last?.live ?? null;
  return { ok: Boolean(hit.ok && live), stage: hit.ok ? "done" : "wait", target, options, pick: pick.id, cmd, live, snap: hit.last?.snapshot ?? await readVehicleLegacyState(page), reason: hit.ok ? null : `terminal-no-owned-live:${target.id}(${cmd?.ret ?? "no-ack"})` };
}

/** 续档后确保名下车辆在 roam 场景内：已有 live 名下车辆直接复用；否则走产品停车终端 summon/rent 召回（不 GM 刷车）。
 *  2026-12-18 实机：最近终端 miami_props:meter@-292.6,41.5 的候选站位被服务端碰撞顶出 14.5m（tp-rejected），
 *  而 g2-dev-g2-04#ensureOwnedRentalLive 只尝试最近一个终端；本 flow 在共享实现失败后按当前玩家位置遍历其余停车终端重试（最多 8 个），
 *  全部仍失败才返回 state 失败（并保留每个终端原因）。 */
export async function ensureVehicleLiveAfterReload(page, { act = null, testInfo = null, preferUid = null } = {}) {
  const snap = await readVehicleLegacyState(page);
  const ownedUids = new Set((snap.owned ?? []).map((o) => o.uid));
  const liveOwned = (snap.live ?? []).filter((v) => v.uid && ownedUids.has(v.uid));
  const preferred = (preferUid && liveOwned.find((v) => v.uid === preferUid)) ?? liveOwned[0] ?? null;
  if (preferred) {
    return { ok: true, reused: true, via: "live-after-reload", uid: preferred.uid, live: preferred, snap, reason: null };
  }
  const res = await ensureOwnedRentalLive(page, { act, testInfo });
  if (res.ok) {
    const after = await readVehicleLegacyState(page);
    const live = (after.live ?? []).find((v) => v.uid === res.uid) ?? (after.live ?? []).find((v) => v.uid && new Set((after.owned ?? []).map((o) => o.uid)).has(v.uid)) ?? null;
    if (live) {
      return {
        ok: true, reused: false, via: res.via ?? "terminal", uid: res.uid ?? live.uid ?? null, live,
        terminal: res.terminal ?? null, options: res.options ?? null, ack: res.res?.ack ?? null,
        snap: after, reason: null,
      };
    }
  }
  const attempts = [];
  if (res?.reason) attempts.push({ id: res.target?.id ?? "nearest", ok: false, reason: res.reason, stage: "initial" });
  const targets = await listCityLootTargets(page, ["parking"]);
  const pos = await page.evaluate(() => {
    const p = window.__game?.loc?.player;
    return p ? { x: Number(p.x), z: Number(p.z) } : null;
  }).catch(() => null);
  const ordered = [...(targets ?? [])]
    .filter((t) => t && t.id && t.enabled !== false && t.hidden !== true && t.id !== res?.target?.id)
    .sort((a, b) => Math.hypot((a.x ?? 0) - (pos?.x ?? 0), (a.z ?? 0) - (pos?.z ?? 0)) - Math.hypot((b.x ?? 0) - (pos?.x ?? 0), (b.z ?? 0) - (pos?.z ?? 0)));
  for (const target of ordered.slice(0, 8)) {
    const alt = await ensureVehicleAtTerminal(page, target, { act, testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e), target }));
    attempts.push({ id: target.id, ok: alt.ok === true, reason: alt.reason ?? null, stage: alt.stage ?? null, pick: alt.pick ?? null });
    if (alt.ok && alt.live) {
      const after = alt.snap ?? await readVehicleLegacyState(page);
      return {
        ok: true, reused: false, via: `terminal-fallback:${alt.pick ?? "summon/rent"}:${target.id}`,
        uid: alt.live.uid ?? null, live: alt.live, terminal: { id: target.id, x: target.x, z: target.z },
        options: alt.options ?? null, ack: alt.cmd ?? null, snap: after, attempts, reason: null,
      };
    }
  }
  const after = await readVehicleLegacyState(page);
  return {
    ok: false, reused: false, via: "terminal", uid: null, live: null,
    terminal: res.target ?? null, options: res.options ?? null, ack: res.res?.ack ?? null,
    snap: after, attempts,
    reason: `${res.reason ?? "vehicle-live-missing-after-reload"}；重试 ${attempts.length - (res?.reason ? 1 : 0)} 个终端均失败`,
  };
}

/** 站到车辆旁（setup：运行时车身几何车头站位 + tpToPoint 校验 + 朝向；不写死坐标）。 */
export async function standNearVehicle(page, { uid = null } = {}) {
  const stand = await standInFrontOfVehicle(page, uid ? { uid } : null).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  return { ok: stand.ok === true, stand, reason: stand.ok ? null : `stand-failed:${stand.reason ?? "unknown"}` };
}

/** 读部件开关（源码常量；只读）。 */
export function readVehicleDamageSwitches() {
  return readPanelDamageSwitches();
}

export default {
  WHEEL_NODE_NAMES,
  readVehicleLegacyState,
  readVehicleWheelNodes,
  waitVehicleWheelsVisible,
  reloadAndResumeRoam,
  ensureVehicleLiveAfterReload,
  standNearVehicle,
  readVehicleDamageSwitches,
};
