/**
 * DEV-G2-02 / ROW-252：边界驶出、后备箱存物、页签切换。
 *
 * 地图：`location.ts:4966-4984` stopAtBorder 把车夹回 def.w/h 内并清速度。
 * 后备箱：菜单 open；`openPanel("trunk",{tab})` tab∈trunk|cargo；存物 `player.transfer` bag→`trunk:<id>`。
 * 车尾站位不能用 findVehicleStandFor（排除后备箱）：按产品 trunkPoint（车型锚点/车身长度）推导，先用产品 grid 预检支撑/水域/胶囊碰撞，再 tpToPoint 校验。
 * 页签读取只用产品结构属性 `[data-panel="trunk"] [role="tab"][data-tab][aria-selected]`，不按文案/按钮文本匹配。
 * CSV 思域 EK → rental。
 */
import { gmSpawnVehicle, gmCall } from "./gm.mjs";
import { pollUntil } from "./poll.mjs";
import { pressActionKey } from "./combat.mjs";
import { tpToPoint, precheckStandPoint } from "./start.mjs";
import {
  boardVehicleByKey, readVehicleCaseState, waitForVehicleState, holdVehicleKey, trunkPointForVehicle,
} from "./vehicle-case.mjs";
import { findVehicleStandFor } from "./vehicle-stand.mjs";
import { selectWorldActionByState } from "./multi-option.mjs";
import { RENTAL_ID } from "./g2-dev-g2-01.mjs";

export { RENTAL_ID, readVehicleCaseState, waitForVehicleState, holdVehicleKey };

export async function boardVehicleDef(page, act, testInfo, defId, gmLog) {
  let st = await readVehicleCaseState(page);
  // 只复用玩家可驾驶的实车（owner=player、未毁）；场景内 AI 警车（owner=police，非巡警 driveBlock 拒绝）不能当测试车。
  const usable = (st.vehicles || []).some((v) => v.defId === defId && v.owner === "player" && !v.destroyed);
  if (!usable) {
    const spawn = await gmSpawnVehicle(page, defId);
    gmLog?.push({ action: `spawnVehicle(${defId}) setup`, ok: spawn?.ok !== false });
    await waitForVehicleState(page, (s) => s.ok && (s.vehicles || []).some((v) => v.defId === defId && v.owner === "player" && !v.destroyed
      && Number.isFinite(v.x) && Number.isFinite(s.player?.x) && Math.hypot(v.x - s.player.x, v.z - s.player.z) <= 20), { timeoutMs: 8_000 });
  }
  if ((await readVehicleCaseState(page)).player?.inVehicle) {
    const riding = (await readVehicleCaseState(page)).riding;
    if (riding?.defId === defId) return { ok: true, reason: "already" };
  }
  const stand = await findVehicleStandFor(page, { defId }, {}).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  let boarded = { ok: false, reason: stand.ok ? null : stand.reason };
  if (stand.ok) {
    await act(page, async () => {
      await selectWorldActionByState(page, "enter").catch(() => undefined);
      await pressActionKey(page, "interact", { settleMs: 0 });
    }, { testInfo, reason: `g2-board-${defId}`, aliveProbe: false, allowPromptMenu: true });
    boarded = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === true && s.riding?.defId === defId, { timeoutMs: 8_000 });
    if (!boarded.ok) {
      await act(page, async () => { await boardVehicleByKey(page); }, { testInfo, reason: `g2-board-f-${defId}`, aliveProbe: false, allowPromptMenu: true });
      boarded = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === true && s.riding?.defId === defId, { timeoutMs: 6_000 });
    }
  }
  if (!boarded.ok) {
    // 兜底：产品命令 ctl.vehicle 直接上车（HUD 聚焦菜单被面板/遮挡吞掉时仍可执行，站位用产品 seatEntryPoint）。
    const cmd = await boardVehicleByCommand(page, act, testInfo, defId).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (cmd.ok) return { ok: true, reason: "command", defId };
    return { ok: false, reason: `board-fail:${cmd.reason ?? stand.reason ?? "unknown"}`, defId };
  }
  return { ok: true, reason: null, defId };
}

export async function boardRental(page, act, testInfo, gmLog) {
  return boardVehicleDef(page, act, testInfo, RENTAL_ID, gmLog);
}

export async function readMapExtent(page) {
  return page.evaluate(() => {
    const loc = window.__game?.loc;
    if (!loc?.def) return { ok: false };
    return {
      ok: true,
      w: Number(loc.def.w),
      h: Number(loc.def.h),
      locId: loc.def?.id ?? null,
      x: Number(loc.player?.x),
      z: Number(loc.player?.z),
    };
  }).catch(() => ({ ok: false }));
}

export function inMapBounds(x, z, ext, pad = 2) {
  if (!ext?.ok || x == null || z == null) return false;
  return x >= -pad && z >= -pad && x <= ext.w + pad && z <= ext.h + pad;
}

export function edgeDist(x, z, ext) {
  if (!ext?.ok) return null;
  return Math.min(x, z, ext.w - x, ext.h - z);
}

/** 产品命令直接上车（不依赖 HUD 聚焦菜单，边界/非路面等镜头聚焦不稳处用）：产品 seatEntryPoint 站位 + ctl.vehicle。 */
export async function boardVehicleByCommand(page, act, testInfo, defId = RENTAL_ID) {
  const plan = await page.evaluate((wantDef) => {
    const l = window.__game?.loc;
    const pl = l?.player;
    if (!l || !pl) return { ok: false, reason: "no-scene" };
    const list = (l.vehicles || []).filter((x) => x.def?.id === wantDef && x.owner === "player" && !x.destroyed && Math.abs(Number(x.alt) || 0) <= 0.6);
    list.sort((a, b) => Math.hypot(a.x - pl.x, a.z - pl.z) - Math.hypot(b.x - pl.x, b.z - pl.z));
    const v = list[0];
    if (!v) return { ok: false, reason: `no-${wantDef}` };
    const p = typeof l.seatEntryPoint === "function" ? l.seatEntryPoint(pl, v, 0) : null;
    if (!p) return { ok: false, reason: "no-entry-point", id: v.id };
    return { ok: true, id: v.id, p: { x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2) } };
  }, defId).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!plan.ok) return { ok: false, reason: plan.reason ?? "plan-failed" };
  const tp = await tpToPoint(page, plan.p, { tolX: 1, tolZ: 1, tolY: 0.9, allowVehicle: true });
  if (!tp.ok && !String(tp.reason ?? "").includes("veh=true")) return { ok: false, reason: `tp:${tp.reason}`, plan };
  await act(page, async () => {
    await page.evaluate(() => { window.__game.act("ctl.vehicle", {}); });
  }, { testInfo, reason: `board-${defId}-cmd`, aliveProbe: false, allowPromptMenu: true });
  const boarded = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === true && s.riding?.defId === defId, { timeoutMs: 8_000 });
  return { ok: boarded.ok, reason: boarded.ok ? null : "board-cmd-timeout", id: plan.id };
}

export async function boardRentalByCommand(page, act, testInfo) {
  return boardVehicleByCommand(page, act, testInfo, RENTAL_ID);
}

export async function approachMapBorder(page, act, testInfo) {
  const ext = await readMapExtent(page);
  if (!ext.ok) return { ok: false, reason: "no-extent" };
  // 城市边缘多为水域/不可站立：先按产品 grid 扫描四边最近的可站立陆地点（不写死坐标），再朝边界方向行驶。
  const plan = await page.evaluate(() => {
    const l = window.__game?.loc;
    const gr = l?.grid;
    const pl = l?.player;
    if (!l || !gr || !pl) return { ok: false, reason: "no-scene-or-grid" };
    const w = Number(l.def?.w);
    const h = Number(l.def?.h);
    const waterY = Number.isFinite(Number(l.def?.waterY)) ? Number(l.def.waterY) : -Infinity;
    const check = (x, z) => {
      let gy = null;
      try { gy = typeof gr.supportY === "function" ? gr.supportY(x, z, 0.28, pl.y, 0.35) : gr.groundAt(x, z); } catch { gy = null; }
      if (!Number.isFinite(Number(gy))) return null;
      gy = Number(gy);
      if (gy <= waterY + 0.05) return null;
      try { if (typeof l.groundAt === "function" && l.groundAt(x, z, gy) === "water") return null; } catch { /* ignore */ }
      let blocked = false;
      try {
        blocked = Boolean(gr.circleBlocked?.(x, z, 0.4, gy + 0.05))
          || Boolean(gr.resolveCircle?.({ x, z }, 0.4, gy + 0.05, gy + 1.6));
      } catch { blocked = true; }
      if (blocked) return null;
      return +gy.toFixed(2);
    };
    const out = [];
    for (let x = 4; x <= w - 4; x += 8) {
      for (let z = 4; z <= h - 4; z += 8) {
        const ed = Math.min(x, z, w - x, h - z);
        if (ed > 60) continue;
        const gy = check(x, z);
        if (gy === null) continue;
        const side = (x <= ed + 0.5) ? "w" : (w - x <= ed + 0.5) ? "e" : (z <= ed + 0.5) ? "n" : "s";
        const dir = side === "w" ? { x: -1, z: 0 } : side === "e" ? { x: 1, z: 0 } : side === "n" ? { x: 0, z: -1 } : { x: 0, z: 1 };
        out.push({ x: +x.toFixed(2), y: gy, z: +z.toFixed(2), edge: +ed.toFixed(1), side, dir });
      }
    }
    out.sort((a, b) => a.edge - b.edge);
    if (!out.length) return { ok: false, reason: "no-clear-border-point" };
    return { ok: true, candidates: out.slice(0, 4) };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
  if (!plan.ok) return { ok: false, reason: plan.reason ?? "no-border-point" };
  let lastFail = null;
  for (const cand of plan.candidates) {
    const tp = await tpToPoint(page, { x: cand.x, y: cand.y, z: cand.z }, { tolX: 2, tolZ: 2.5, tolY: 1.5, allowVehicle: true });
    if (!tp.ok && !String(tp.reason ?? "").includes("veh=true")) { lastFail = `border-tp:${tp.reason}`; continue; }
    // 朝向边界方向，让随后在玩家旁刷出的租车车头正对边界。
    await page.evaluate(({ dx, dz }) => {
      const pl = window.__game?.loc?.player;
      const v = window.__view;
      if (!pl) return;
      const yaw = Math.atan2(dx, dz);
      if (v) v.yaw = yaw;
      pl.yaw = yaw;
    }, { dx: cand.dir.x, dz: cand.dir.z }).catch(() => undefined);
    await page.waitForTimeout(350);
    const spawn = await gmCall(page, "spawnVehicle", [RENTAL_ID]).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    const spawned = await waitForVehicleState(page, (s) => s.ok && (s.vehicles || []).some((v) => v.defId === RENTAL_ID
      && Number.isFinite(v.x) && Number.isFinite(s.player?.x) && Math.hypot(v.x - s.player.x, v.z - s.player.z) <= 12), { timeoutMs: 8_000 });
    if (!spawned.ok) { lastFail = `border-spawn:${spawn?.error ?? "not-near"}`; continue; }
    await page.waitForTimeout(500);
    const boarded = await boardRentalByCommand(page, act, testInfo).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!boarded.ok) { lastFail = `border-board:${boarded.reason ?? "failed"}`; continue; }
    // 朝边界持续行驶；接近边界（edgeDist<=22m，满足 nearEdge<25）即松 W 并拉手刹停住，避免越过城市出口触发切图离场。
    await act(page, async () => {
      await page.keyboard.down("w");
      try {
        for (let i = 0; i < 70; i += 1) {
          await page.waitForTimeout(150);
          const st = await readVehicleCaseState(page);
          const r = st.riding;
          if (!st.ok || !st.player?.inVehicle || !r) break;
          const d = edgeDist(r.x, r.z, ext);
          if (d != null && d <= 22) break;
        }
      } finally {
        await page.keyboard.up("w").catch(() => undefined);
        await page.keyboard.down("Space");
        try { await page.waitForTimeout(1_500); } finally { await page.keyboard.up("Space").catch(() => undefined); }
      }
    }, { testInfo, reason: "border-drive", aliveProbe: false, allowPromptMenu: true });
    await page.waitForTimeout(400);
    const after = await readVehicleCaseState(page);
    const r = after.riding;
    const x = r?.x, z = r?.z;
    return {
      ok: true,
      ext,
      x, z,
      inMap: inMapBounds(x, z, ext, 2),
      nearEdge: edgeDist(x, z, ext) != null && edgeDist(x, z, ext) < 25,
      destroyed: after?.riding?.destroyed === true,
      locId: ext.locId,
      stillInVehicle: after?.player?.inVehicle === true,
      vehicleDefId: after?.riding?.defId ?? null,
      borderPoint: cand,
    };
  }
  return { ok: false, reason: lastFail ?? "no-border-attempt", point: plan.candidates[0] };
}

export async function findTrunkStand(page) {
  const st = await readVehicleCaseState(page);
  const rentals = (st.vehicles || []).filter((x) => x.defId === RENTAL_ID && Number.isFinite(x.x) && Number.isFinite(x.z));
  rentals.sort((a, b) => Math.hypot(a.x - (st.player?.x ?? a.x), a.z - (st.player?.z ?? a.z)) - Math.hypot(b.x - (st.player?.x ?? b.x), b.z - (st.player?.z ?? b.z)));
  const v = rentals[0] ?? (st.vehicles || []).find((x) => x.defId === RENTAL_ID) ?? st.vehicles?.[0];
  if (!v || v.x == null || v.z == null) return { ok: false, reason: "no-vehicle" };
  const pt = trunkPointForVehicle(v);
  if (!pt) return { ok: false, reason: "no-trunk-point", vehicle: v };
  // 车尾站位由产品 trunkPoint（车型锚点/车身长度）推导，先经产品 grid 碰撞/水域预检再单次 tpToPoint。
  const check = await precheckStandPoint(page, { x: pt.x, z: pt.z, y: v.y ?? 0 });
  if (!check.ok) return { ok: false, reason: `trunk-stand:${check.reason}`, point: pt, precheck: check, uid: v.uid, id: v.id };
  const tp = await tpToPoint(page, check.point, { tolX: 2, tolZ: 2.5, tolY: 1.2 });
  if (!tp.ok) return { ok: false, reason: `trunk-tp:${tp.reason}`, point: check.point, tp, uid: v.uid, id: v.id };
  return { ok: true, x: check.point.x, z: check.point.z, y: check.point.y, localZ: pt.localZ, pointSource: pt.source, tp, precheck: check, uid: v.uid, id: v.id };
}

/** 读后备箱面板/页签的产品结构状态（只用 data-panel / role=tab / data-tab / aria-selected，不依赖文案）。 */
export async function readTrunkPanelState(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const vis = (el) => Boolean(el && el.getClientRects().length > 0);
    const panels = [...document.querySelectorAll('[data-panel="trunk"]')];
    const panelOpen = panels.some(vis);
    const scoped = [...document.querySelectorAll('[data-panel="trunk"] [role="tab"][data-tab]')];
    const tabs = (scoped.length ? scoped : [...document.querySelectorAll('[role="tab"][data-tab]')]).filter(vis);
    const detail = tabs.map((el) => ({
      id: el.getAttribute("data-tab"),
      selected: el.getAttribute("aria-selected") === "true" || el.classList.contains("is-active"),
    }));
    const boxKey = g?.mirrorBox?.key ?? null;
    const playerBox = g?.loc?.player?.box ?? null;
    const productHeld = String(boxKey ?? playerBox ?? "").startsWith("trunk:");
    return {
      open: panelOpen || productHeld,
      panel: panelOpen,
      productHeld,
      boxKey,
      playerBox,
      tabs: detail.map((d) => d.id),
      activeTab: detail.find((d) => d.selected)?.id ?? null,
      detail,
    };
  }).catch(() => ({ open: false, panel: false, boxKey: null, playerBox: null, tabs: [], activeTab: null, detail: [] }));
}

export async function openTrunkPanel(page, act, testInfo) {
  await act(page, async () => {
    await selectWorldActionByState(page, "open").catch(() => undefined);
    await pressActionKey(page, "interact", { settleMs: 0 });
  }, { testInfo, reason: "trunk-open", aliveProbe: false, allowPromptMenu: true });
  const waited = await pollUntil(
    () => readTrunkPanelState(page),
    (s) => s?.open === true,
    { label: "trunk-panel", timeoutMs: 8_000, pollMs: 200 },
  );
  return { ...waited, state: waited.value ?? waited.last ?? null };
}

/** 原生 click on `[role=tab][data-tab]`（id: trunk|cargo；兼容旧中文名映射），等 aria-selected 收敛。 */
export async function clickTrunkTab(page, name) {
  const TAB_IDS = { "后备箱": "trunk", "货物": "cargo" };
  const tabId = TAB_IDS[name] ?? name;
  if (tabId !== "trunk" && tabId !== "cargo") return { ok: false, reason: `bad-tab:${name}`, tab: tabId };
  const clicked = await page.evaluate((want) => {
    const vis = (el) => Boolean(el && el.getClientRects().length > 0);
    const all = [...document.querySelectorAll('[role="tab"][data-tab]')].filter(vis);
    const scoped = all.filter((el) => el.closest('[data-panel="trunk"]'));
    const pool = scoped.length ? scoped : all;
    const el = pool.find((e) => e.getAttribute("data-tab") === want);
    if (!el) return { ok: false, reason: "no-tab", found: pool.map((e) => e.getAttribute("data-tab")) };
    el.click();
    return { ok: true };
  }, tabId).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  if (!clicked.ok) return { ...clicked, tab: tabId };
  const waited = await pollUntil(
    () => readTrunkPanelState(page),
    (s) => s?.activeTab === tabId,
    { label: `trunk-tab-${tabId}`, timeoutMs: 4_000, pollMs: 150 },
  );
  const state = waited.value ?? waited.last ?? null;
  return { ok: waited.ok, tab: tabId, activeTab: state?.activeTab ?? null, state, reason: waited.ok ? null : `tab-not-active:${state?.activeTab ?? "unknown"}` };
}

export async function readBagTrunk(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const bag = (g?.p?.inv?.slots ?? []).map((s, i) => (s ? { slot: i, id: s.id, n: s.n ?? 1 } : null)).filter(Boolean);
    const pl = g?.loc?.player;
    const all = g?.loc?.vehicles ?? [];
    const rentals = all.filter((x) => x?.def?.id === "rental");
    rentals.sort((a, b) => Math.hypot((a.x ?? 0) - (pl?.x ?? 0), (a.z ?? 0) - (pl?.z ?? 0)) - Math.hypot((b.x ?? 0) - (pl?.x ?? 0), (b.z ?? 0) - (pl?.z ?? 0)));
    const v = pl?.vehicle ?? rentals[0] ?? all[0];
    const trunkKey = v ? `trunk:${v.id}` : null;
    // 联机副本里 v.trunk.slots 不随后备箱内容同步；打开后备箱后权威客户端视图在 g.mirrorBox（key=trunk:<id>）。
    const mb = g?.mirrorBox && trunkKey && g.mirrorBox.key === trunkKey ? g.mirrorBox : null;
    const slotsRaw = mb?.inv?.slots ?? v?.trunk?.slots ?? [];
    const trunk = slotsRaw.map((s, i) => (s ? { slot: i, id: s.id, n: s.n ?? 1 } : null)).filter(Boolean);
    return {
      bag,
      trunk,
      bagCount: bag.reduce((n, s) => n + (s.n || 1), 0),
      trunkCount: trunk.reduce((n, s) => n + (s.n || 1), 0),
      firstBag: bag[0] ?? null,
      trunkKey,
      trunkSource: mb ? "mirrorBox" : "vehicle-copy",
    };
  }).catch(() => ({ bag: [], trunk: [], bagCount: 0, trunkCount: 0, firstBag: null, trunkKey: null }));
}

export async function putBagItemToTrunk(page, slot) {
  return page.evaluate((fromSlot) => {
    const g = window.__game;
    const pl = g?.loc?.player;
    const all = g?.loc?.vehicles ?? [];
    const rentals = all.filter((x) => x?.def?.id === "rental");
    rentals.sort((a, b) => Math.hypot((a.x ?? 0) - (pl?.x ?? 0), (a.z ?? 0) - (pl?.z ?? 0)) - Math.hypot((b.x ?? 0) - (pl?.x ?? 0), (b.z ?? 0) - (pl?.z ?? 0)));
    const v = pl?.vehicle ?? rentals[0] ?? all[0];
    if (!v) return { ok: false, reason: "no-vehicle" };
    const err = g.act("player.transfer", { from: "bag", slot: fromSlot, to: `trunk:${v.id}` });
    return { ok: !err, error: err ? String(err) : null, slot: fromSlot, key: `trunk:${v.id}` };
  }, slot);
}

export async function readTrunkHud(page) {
  const state = await readTrunkPanelState(page);
  return { open: state.open, panel: state.panel, tabs: state.tabs, activeTab: state.activeTab, active: state.activeTab, detail: state.detail, boxKey: state.boxKey, playerBox: state.playerBox };
}
