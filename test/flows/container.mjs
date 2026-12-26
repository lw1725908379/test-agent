/**
 * container：城市容器搜刮 helper（ROW-122-134 容器搜刮与背包链；供后续搜刮/背包类用例复用）。
 *
 * 产品事实（源码实读，pulled a4772364d7）：
 *   - 开柜：世界「搜索」动作 1.5s（city/index.ts:1427）→ openBox + revealLoot；面板根锚点 [data-rn-component="container-window-view"]；
 *   - 逐格揭示：city/lootSession.ts（reveals 持久化在 g.s.sys.city.reveals，重开继续不重扫）；每格 scan=2*(w+h)*0.145s；
 *   - 取一件：PC 面板双击格子（ui/panels/inventory.ts:814 onDoubleClickCell → player.transfer）；格子 .rn-pc-cw-cell[data-slot]；
 *   - 全部拿走：底栏 .rn-pc-cw-take-btn 点击 或 按交互键 E（takeAllKeys：keydown 且 !repeat 即 player.takeAll，无长按阈值）；
 *   - 离开交互距离 > BOX_REACH 6m（boxes.ts:47）→ 释放占用并关面板；
 *   - 背包：PC 格子 .rn-pc-bag-cell[data-slot]（dataset.kind/is-empty/is-cash/dragStack/cashAmount）；
 *   - 联机 viewer 不下发 city.contents/reveals（net/host.ts:1849 剥离）→ 件数只能开柜后从 mirrorBox 读，候选按“开柜探测”分桶。
 *
 * 约束：本 helper 只读产品状态 + 发真实输入（按键/点击/双击）；GM 传送仅作离开交互距离的 setup（由调用方标注）。
 */
import { listInteractables } from "../../packages/precise-interact/index.mjs";
import { readLootState, freeMainCells, countItems } from "./loot-state.mjs";
import { tpToPoint } from "./start.mjs";

export const CONTAINER_KIND = "city_container";

/** 选择器集中处（PC 双栏容器窗口；旧/Mobile .loot-shell 由 loot-state 兜底）。 */
export const SEL = {
  containerRoot: '[data-rn-component="container-window-view"]',
  containerCell: '[data-rn-component="container-window-view"] .rn-pc-cw-item-grid .rn-pc-cw-cell[data-slot]',
  takeBtn: '[data-rn-component="container-window-view"] .rn-pc-cw-take-btn',
  bagCell: '[data-rn-inv-slot="bag"] .rn-pc-bag-cell[data-slot], [data-rn-component="bag-window-view"] .rn-pc-bag-cell[data-slot]',
};

/**
 * 当前地图可用的 city_container 候选（静态 def.inter 全量枚举：运行时 interById 只有玩家附近已实例化的
 * 十余个柜子；联机 viewer 不下发 contents/reveals，件数开柜后从 mirrorBox 读）。
 * 过滤：kind=city_container、enabled、非 hidden、非 data.pick（直接拾取型不走面板）；y 取静态/网格地面高度。
 */
export async function listContainerCandidates(page) {
  const list = await page.evaluate((kind) => {
    const l = window.__game?.loc;
    const defs = Array.isArray(l?.def?.inter) ? l.def.inter : [];
    const map = l?.interById;
    const live = !map ? [] : (typeof map.values === "function" ? [...map.values()] : Object.values(map));
    const byId = new Map();
    const push = (v) => {
      if (!v || v.kind !== kind) return;
      if (v.hidden === true || v.enabled === false) return;
      const d = v.data || {};
      if (d.pick === true) return;
      // 收银台（bp_register）是 multi_step_direct「拿取现金」世界连点，不开容器面板 → 不纳入面板容器候选
      if (d.table === "cash_register" || d.blueprintId === "bp_register") return;
      const id = String(v.id || "");
      if (!id || byId.has(id)) return;
      const x = Number(v.x);
      const z = Number(v.z);
      if (!Number.isFinite(x) || !Number.isFinite(z)) return;
      let y = Number.isFinite(Number(v.y)) ? Number(v.y) : null;
      if (y === null) {
        try { y = l?.grid?.groundAt ? Number(l.grid.groundAt(x, z)) : null; } catch (e) { y = null; }
      }
      // 服务端冷却/揭示键：cooldowns/reveals/contents 用 data.target ?? it.id（city/index.ts searchLoot）
      const target = d.target ? String(d.target) : null;
      const zone = v.zone ? String(v.zone) : null;
      // 所属楼栋 zone.id（buildingReset.ts：resolveBuildingId=zone.parent??id；无 zone 再用 zoneAt 兜底）
      let building = null;
      try {
        const zones = l?.def?.zones || [];
        const zd = zone ? zones.find((q) => q.id === zone) : null;
        const rootId = zd ? (zd.parent ?? zd.id) : null;
        const root = rootId ? zones.find((q) => q.id === rootId) : null;
        if (root && root.kind === "building") building = root.id;
        else {
          const zz = l?.zoneAt ? l.zoneAt(x, z, "building") : null;
          if (zz && zz.kind === "building") building = zz.id;
        }
      } catch { building = null; }
      byId.set(id, {
        id, kind: v.kind, label: v.label ?? null, x, z,
        y: Number.isFinite(y) ? y : null,
        radius: Number.isFinite(Number(v.radius)) ? Number(v.radius) : 1.6,
        table: d.table ?? null,
        zone, target, building,
      });
    };
    for (const v of defs) push(v);
    for (const v of live) push(v);
    return [...byId.values()];
  }, CONTAINER_KIND).catch(() => null);
  if (Array.isArray(list) && list.length) return list;
  const all = await listInteractables(page, { kind: CONTAINER_KIND });
  return all
    .filter((c) => c.enabled && !c.hidden && Number.isFinite(c.x) && Number.isFinite(c.z))
    .map((c) => ({ ...c, zone: null, target: null, building: null }));
}

/**
 * 客户端同步的城市冷却表（city.cooldowns 键 + 建筑冷却表 city.buildings）。
 * 产品事实（buildingReset.ts resetPoint / city/index.ts searchLoot）：开柜把 reveals/contents 写进服务端城市存档并设
 * cooldowns[id]=clockH+10；楼栋选中活动后 180s（银行 240s，有人在内顺延 120s）整栋 restore → resetPoint 删除该楼所有点的
 * cooldowns/reveals/contents 并复位 looted/opened。host 同步城市切片时剥离 reveals/contents、保留 cooldowns/buildings，
 * 因此「cooldowns 含该柜键」= 揭示仍在/仍在冷却，「不在表中」= 未开或已随楼栋重置刷新（可复用）。
 */
export async function readCityCooldownState(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const city = g?.s?.sys?.city;
    if (!city) return null;
    return {
      cooldowns: city.cooldowns ? Object.keys(city.cooldowns) : [],
      buildings: city.buildings ? Object.keys(city.buildings) : [],
      clockH: Number.isFinite(Number(g?.clockH)) ? Number(g.clockH) : null,
    };
  }).catch(() => null);
}

/** 等待交互物懒实例化（l.getInter(id) 出现；TP 到附近后由分区流式加载创建）。 */
export async function waitLiveInter(page, id, { timeoutMs = 3000, pollMs = 150 } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const ok = await page.evaluate((tid) => {
      const l = window.__game?.loc;
      const it = l?.getInter ? l.getInter(tid) : null;
      return Boolean(it && it.enabled !== false && it.hidden !== true);
    }, id).catch(() => false);
    if (ok) return true;
    await page.waitForTimeout(pollMs);
  }
  return false;
}

/** 面板是否真正可见。 */
export async function panelOpen(page) {
  return page.evaluate(() => {
    const el = document.querySelector('[data-rn-component="container-window-view"]');
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2;
  }).catch(() => false);
}

/**
 * 围绕目标找一个可站立且距离 > minDist 的点（用于 126 离开交互距离 >6m 的 setup 落点）。
 * 判定用产品 loc.standable(x,z,y)；返回 { ok, x, z, y, dist }。
 */
export async function findFarStandPoint(page, target, { minDist = 7.5, maxDist = 16 } = {}) {
  return page.evaluate((cfg) => {
    const l = window.__game?.loc;
    const p = l?.player;
    if (!l || !p) return { ok: false, reason: "no-scene" };
    const tx = Number(cfg.x);
    const tz = Number(cfg.z);
    const py = Number(p.y);
    if (!Number.isFinite(tx) || !Number.isFinite(tz)) return { ok: false, reason: "bad-target" };
    const standable = (x, z, y) => {
      try {
        return typeof l.standable === "function" ? Boolean(l.standable(x, z, y)) : false;
      } catch (e) {
        return false;
      }
    };
    const wy = Number(l?.def?.waterY);
    for (let d = cfg.minDist; d <= cfg.maxDist; d += 1.5) {
      for (let k = 0; k < 36; k += 1) {
        const a = (k / 36) * Math.PI * 2;
        const x = tx + Math.cos(a) * d;
        const z = tz + Math.sin(a) * d;
        if (Math.hypot(x - tx, z - tz) < cfg.minDist) continue;
        let gy = null;
        try { gy = l?.grid?.groundAt ? Number(l.grid.groundAt(x, z)) : null; } catch (e) { gy = null; }
        if (gy === null || !Number.isFinite(gy)) gy = py;
        if (Number.isFinite(wy) && gy <= wy + 0.3) continue;
        if (!standable(x, z, gy)) continue;
        if (!standable(x + 0.6, z, gy) || !standable(x - 0.6, z, gy) || !standable(x, z + 0.6, gy) || !standable(x, z - 0.6, gy)) continue;
        return { ok: true, x: +x.toFixed(2), z: +z.toFixed(2), y: +gy.toFixed(2), dist: +Math.hypot(x - tx, z - tz).toFixed(2) };
      }
    }
    return { ok: false, reason: "no-far-standable-point" };
  }, { x: target.x, z: target.z, minDist, maxDist }).catch(() => ({ ok: false, reason: "eval-err" }));
}

/** 找一个离容器 > minDist 的安全落点（优先用产品 loc.def.spawns 出生/出入口点，并用 grid 预检地面/水域/碰撞）。 */
export async function findFarSpawnPoint(page, target, { minDist = 7.5 } = {}) {
  return page.evaluate((cfg) => {
    const l = window.__game?.loc;
    const p = l?.player;
    const gr = l?.grid;
    if (!l || !p) return { ok: false, reason: "no-scene" };
    const tx = Number(cfg.x);
    const tz = Number(cfg.z);
    if (!Number.isFinite(tx) || !Number.isFinite(tz)) return { ok: false, reason: "bad-target" };
    const waterY = Number.isFinite(Number(l?.def?.waterY)) ? Number(l.def.waterY) : -Infinity;
    const sp = l?.def?.spawns ?? {};
    const cands = [];
    for (const arr of Object.values(sp)) {
      for (const s of (arr || [])) {
        if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.z)) continue;
        const d = Math.hypot(s.x - tx, s.z - tz);
        if (d <= cfg.minDist) continue;
        let y = Number.isFinite(Number(s.y)) ? Number(s.y) : null;
        if (y === null && typeof gr?.groundAt === "function") {
          try { y = Number(gr.groundAt(s.x, s.z)); } catch { y = null; }
        }
        if (!Number.isFinite(Number(y))) continue;
        if (Number(y) <= waterY + 0.05) continue;
        let blocked = false;
        try {
          blocked = Boolean(gr?.circleBlocked?.(s.x, s.z, 0.35, Number(y) + 0.05))
            || Boolean(gr?.resolveCircle?.({ x: s.x, z: s.z }, 0.35, Number(y) + 0.05, Number(y) + 1.6));
        } catch { blocked = true; }
        if (blocked) continue;
        cands.push({ x: s.x, z: s.z, y: Number(y), dist: d });
      }
    }
    if (!cands.length) return { ok: false, reason: "no-far-spawn" };
    cands.sort((a, b) => a.dist - b.dist);
    const pick = cands[0];
    return { ok: true, x: +pick.x.toFixed(2), z: +pick.z.toFixed(2), y: +pick.y.toFixed(2), dist: +pick.dist.toFixed(2) };
  }, { x: target.x, z: target.z, minDist }).catch(() => ({ ok: false, reason: "eval-err" }));
}

/** GM TP 离开交互距离（setup，调用方注明）；返回 { ok, reason, far, pos, distToTarget }。 */
export async function teleportAwayFrom(page, target, { minDist = 7.5 } = {}) {
  let far = await findFarSpawnPoint(page, target, { minDist });
  if (!far.ok) far = await findFarStandPoint(page, target, { minDist, maxDist: minDist + 10 });
  if (!far.ok) return { ok: false, reason: far.reason ?? "no-far-point", far };
  const tp = await tpToPoint(page, { x: far.x, z: far.z, y: far.y ?? target.y ?? 0.2 }, { tolX: 2, tolZ: 2.5, tolY: 1.2 })
    .catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 100) }));
  if (tp?.ok === false) return { ok: false, reason: `tp:${tp.reason ?? tp.error ?? "failed"}`, far, tp };
  let pos = null;
  const t0 = Date.now();
  while (Date.now() - t0 < 4_000) {
    pos = await page.evaluate(() => {
      const p = window.__game?.loc?.player;
      return p ? { x: p.x, z: p.z, y: p.y } : null;
    }).catch(() => null);
    if (pos && Math.hypot(pos.x - far.x, pos.z - far.z) < 2.5) break;
    await page.waitForTimeout(150);
  }
  const distToTarget = pos ? Math.hypot(pos.x - target.x, pos.z - target.z) : null;
  const ok = Boolean(pos && distToTarget !== null && distToTarget > 6.5);
  return { ok, reason: ok ? null : `near(${distToTarget === null ? "?" : distToTarget.toFixed(1)})`, far, tp, pos, distToTarget };
}

export async function pressE(page) {
  await page.keyboard.press("e");
}

export async function holdE(page, ms) {
  await page.keyboard.down("e");
  await page.waitForTimeout(ms);
  await page.keyboard.up("e");
}

export async function pressEsc(page) {
  await page.keyboard.press("Escape");
}

/** 双击 PC 容器窗口里的指定格子（单次取用；产品 onDoubleClickCell → player.transfer）。 */
export async function dblClickCell(page, slot) {
  const sel = `${SEL.containerRoot} .rn-pc-cw-item-grid .rn-pc-cw-cell[data-slot="${Number(slot)}"]`;
  const loc = page.locator(sel).first();
  try {
    await loc.waitFor({ state: "visible", timeout: 2_500 });
    await loc.dblclick({ timeout: 3_000 });
    return { ok: true, via: "ui:dblclick", slot: Number(slot) };
  } catch (err) {
    return { ok: false, via: "ui:dblclick", slot: Number(slot), error: String(err?.message ?? err).slice(0, 120) };
  }
}

/** 读底栏「快速拿取/全部拿走」按钮状态（disabled/reason/label）。 */
export async function readTakeBtn(page) {
  return page.evaluate(() => {
    const root = document.querySelector('[data-rn-component="container-window-view"]');
    const b = root ? root.querySelector(".rn-pc-cw-take-btn") : null;
    if (!b) return null;
    return {
      disabled: Boolean(b.disabled),
      ariaDisabled: b.getAttribute("aria-disabled") === "true",
      busy: b.getAttribute("aria-busy") === "true" || b.classList.contains("is-busy"),
      label: (root.querySelector(".rn-pc-cw-take-label")?.textContent || "").trim() || null,
      reason: (root.querySelector(".rn-pc-cw-reason-pill")?.textContent || "").trim() || null,
      kbd: (root.querySelector(".rn-pc-cw-kbd")?.textContent || "").trim() || null,
    };
  }).catch(() => null);
}

/** 点击底栏「快速拿取/全部拿走」按钮（enabled 时才点；disabled 直接返回原因）。 */
export async function clickTakeBtn(page) {
  const meta = await readTakeBtn(page);
  if (!meta) return { ok: false, via: "ui:take-btn", reason: "btn-missing" };
  if (meta.disabled || meta.ariaDisabled) return { ok: false, via: "ui:take-btn", disabled: true, ...meta };
  try {
    await page.locator(SEL.takeBtn).first().click({ timeout: 3_000 });
    return { ok: true, via: "ui:take-btn", ...meta };
  } catch (err) {
    return { ok: false, via: "ui:take-btn", error: String(err?.message ?? err).slice(0, 120), ...meta };
  }
}

/** 轮询到指定容器 box 出现（mirrorBox.key === key），可选要求 pending>0（读条中）。 */
export async function waitBoxKey(page, key, { timeoutMs = 15_000, pollMs = 120, requirePending = false } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await readLootState(page, { key });
    if (last?.box && last.box.key === key && (!requirePending || Number(last.box.pending ?? 0) > 0)) {
      return { ok: true, state: last, ms: Date.now() - t0 };
    }
    await page.waitForTimeout(pollMs);
  }
  return { ok: false, state: last, ms: Date.now() - t0 };
}

/** 轮询到指定容器揭示完成（pending===0）。 */
export async function waitPendingZero(page, key, { timeoutMs = 15_000, pollMs = 150 } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await readLootState(page, { key });
    if (last?.box && last.box.key === key && Number(last.box.pending ?? 0) === 0) {
      return { ok: true, state: last, ms: Date.now() - t0 };
    }
    await page.waitForTimeout(pollMs);
  }
  return { ok: false, state: last, ms: Date.now() - t0 };
}

/** 轮询到指定容器清空（box 消失/关闭 或 0 件 0 现金 且 pending 0）。 */
export async function waitBoxEmptied(page, key, { timeoutMs = 10_000, pollMs = 150 } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await readLootState(page);
    const b = last?.box;
    if (!b || b.key !== key) return { ok: true, closed: true, state: last, ms: Date.now() - t0 };
    if (Number(b.pending ?? 0) === 0 && countItems(b.slots) === 0 && Number(b.cash ?? 0) === 0) {
      return { ok: true, closed: false, state: last, ms: Date.now() - t0 };
    }
    await page.waitForTimeout(pollMs);
  }
  return { ok: false, state: last, ms: Date.now() - t0 };
}

/** 容器件数（按 stack n 汇总）。 */
export function boxUnits(box) {
  return countItems(box?.slots ?? []);
}

/** 容器非空槽数。 */
export function boxSlotsFilled(box) {
  return (box?.slots ?? []).filter(Boolean).length;
}

/** 主背包空位：面板打开且 UI 格子齐全用 freeMainCells（ui-cells）；否则按 slots 近似（slots-approx，仅限 1×1/空包场景）。 */
export function freeCellsOf(state) {
  const viaUi = freeMainCells(state);
  if (Number.isInteger(viaUi)) return { free: viaUi, via: "ui-cells" };
  const b = state?.bag;
  if (!b || !Number.isInteger(b.gridEnd) || !Array.isArray(b.slots)) return { free: null, via: "none" };
  const occ = b.slots.slice(0, b.gridEnd).filter(Boolean).length;
  return { free: b.gridEnd - occ, via: "slots-approx" };
}

/**
 * 守恒（宽松版）：before 要求容器已完全揭示；after 容器可为空/已关闭（按 0 件 0 现金算）。
 * 背包 + 容器 + 现金按 id 计数完全一致 → true。
 */
export function conserve(before, after) {
  const b = before?.box;
  if (!b || Number(b.pending ?? 0) > 0) return false;
  const a = after?.box && Number(after.box.pending ?? 0) === 0 ? after.box : null;
  const combine = (state, box) => {
    const map = {};
    for (const s of state?.bag?.slots ?? []) if (s?.id) map[s.id] = (map[s.id] ?? 0) + (Number(s.n) || 0);
    for (const s of box?.slots ?? []) if (s?.id) map[s.id] = (map[s.id] ?? 0) + (Number(s.n) || 0);
    map.__cash = (Number(state?.bag?.cash) || 0) + (Number(box?.cash) || 0);
    return map;
  };
  const bm = combine(before, b);
  const am = combine(after, a);
  const keys = new Set([...Object.keys(bm), ...Object.keys(am)]);
  for (const k of keys) if ((bm[k] ?? 0) !== (am[k] ?? 0)) return false;
  return true;
}


/** 产品路径丢弃全部现金（player.dropCash；GM removeItem 不支持现钞）。调用方先 moveToIsolatedSpot 避免遗落物污染锚点。 */
export async function dropCashViaProduct(page) {
  const st0 = await readLootState(page);
  const cash = Number(st0?.bag?.cash ?? 0);
  if (!(cash > 0)) return { ok: true, dropped: 0, left: 0, cash: 0 };
  const r = await page.evaluate(async (c) => {
    const g = window.__game?.link?.g ?? window.__game;
    if (!g?.act) return { ok: false, err: "no-act" };
    const expected = Number(g.p?.cash ?? 0);
    if (expected <= 0) return { ok: true, skipped: true };
    const amount = Math.min(Number(c.amount) || expected, expected);
    const err = g.act("player.dropCash", { amount, expected });
    return { ok: !err, err: err ? String(err) : null };
  }, { amount: cash }).catch((e) => ({ ok: false, err: String(e?.message ?? e).slice(0, 100) }));
  let last = cash;
  const t0 = Date.now();
  while (Date.now() - t0 < 5_000) {
    await page.waitForTimeout(200);
    const st = await readLootState(page);
    last = Number(st?.bag?.cash ?? 0);
    if (last <= 0) break;
  }
  return { ok: Boolean(r.ok) && last <= 0, dropped: cash - last, left: last, cash, err: r.err ?? null };
}

/** 状态驱动轮询（predicate 为 Node 侧函数）。 */
export async function waitFor(page, predicate, { timeoutMs = 8_000, pollMs = 150 } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await readLootState(page);
    if (predicate(last)) return { ok: true, state: last, ms: Date.now() - t0 };
    await page.waitForTimeout(pollMs);
  }
  return { ok: false, state: last, ms: Date.now() - t0 };
}
