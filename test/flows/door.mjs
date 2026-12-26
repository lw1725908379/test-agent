/**
 * door：门与封锁（ROW-110~120）。
 *
 * 复用（不重造）：
 *   - 世界菜单读 `multi-option.readMenuModel` / `readMenuPrompt`（**不按 E 打开菜单**——菜单随接近自动出现，
 *     E 是「执行选中项」，默认选中首个未 blocked，110 这类只读用例按 E 会直接破门）；
 *   - TP / 落点一律走 `start.tpToPoint`（车外 / 落地 / 非水域 / 非游泳强校验）——**本文件不裸 gm.teleport**
 *     （check-coord-guard 白名单仅 start/tp/vehicle-stand/stand）。
 *
 * 判据来源（产品源码，实读核对）：
 *   - 门实体 `loc.doors: Map<doorId, Door>`（location.ts:365,724）；
 *     Door{lock,breakable,alarmId,zone,open,unlocked,stuckOpen,...}（entities.ts:411-436）
 *   - 门交互物 id = `"door:"+doorId`，label 恒「门」、kind="door"、radius=2.3（location.ts:732-745）
 *   - 「走哪条路径」唯一权威 = `doorOpened` 事件 {loc,door,ch,method}（location.ts:1801,1817；
 *     method ∈ free|key|lockpick|force|system）
 *   - 「无声响警报」= `loc.noise(x,z,radius,kind,by)` 未被调用（location.ts:3281；破门 force 才 noise(…,30,"crash")）
 *   - 进入室内用 `loc.zoneAt(x,z,"building")?.id`（location.ts:2188）——`loc.def.id` 恒 roam，进屋不切 loc
 *
 * 选门不写死建筑 / 门 id：按 `door.zone → zone.type/name` + `door.lock` 运行时筛（buildingId 不可靠，一律用 zone）。
 */
import fs from "node:fs";
import path from "node:path";
import { tpToPoint, precheckStandPoint } from "./start.mjs";
import { readInteractable, resolveStand, faceTarget, readInReach } from "./stand.mjs";
import { readMenuModel, readMenuPrompt } from "./multi-option.mjs";

export const DOOR_STATE_KEYS = ["locId", "door", "zone", "opened", "noise"];

const DOOR_INTER_PREFIX = "door:";
/** 钥匙类锁前缀（KEY_BY_LOCK 映射的 opens 值：RoomKey* / VipKey* / safe_*）。 */
const KEY_LOCK_RE = /^(?:RoomKey|VipKey|safe_)/;

/**
 * 产品物品数据（含钥匙 `key.opens` 映射）。运行时游戏对象**不暴露** `ITEMS` / `KEY_BY_LOCK` / `item()`
 * （2026-12-10 实测：hasITEMS/hasKEY/hasItemFn 全 false；门 inter.data 只有 `{door}`），
 * 故读产品配置常量文件——与 `KEY_BY_LOCK`（`core/data/index.ts:18`：`def.key.opens → def`）同源。
 * 找不到 / 读不到返回 null，由调用方按 data-precondition skip（不写死钥匙 id）。
 */
const ITEMS_TS = path.resolve(import.meta.dirname, "../../../redname/game/src/core/data/items.ts");
const ITEMS_JSON = path.resolve(import.meta.dirname, "../../../redname/shared/dictionaries/items-weapons.json");

export function resolveKeyIdForLock(lock) {
  if (!lock) return null;
  // 2026-12-13 产品把物品真源迁到 shared/dictionaries/items-weapons.json（items.ts 只剩薄封装），先读 JSON
  try {
    const doc = JSON.parse(fs.readFileSync(ITEMS_JSON, "utf8"));
    const table = doc.items ?? doc;
    const entries = Array.isArray(table) ? table : Object.entries(table).map(([id, v]) => ({ id, ...(v ?? {}) }));
    const hit = entries.find((x) => x?.key?.opens === lock);
    if (hit?.id) return hit.id;
  } catch { /* 回退到旧 TS 正则 */ }
  try {
    const src = fs.readFileSync(ITEMS_TS, "utf8");
    const re = /id:\s*"([^"]+)"[^{}]*?key:\s*\{\s*opens:\s*"([^"]+)"/g;
    let m;
    while ((m = re.exec(src)) !== null) {
      if (m[2] === lock) return m[1];
    }
    return null;
  } catch {
    return null;
  }
}

/** 读单扇门的运行时状态 + 交互物 + zone 信息；导航期 / 无场景返回 null。 */
export async function readDoor(page, doorId) {
  try {
    return await page.evaluate((id) => {
      const l = window.__game?.loc;
      if (!l) return null;
      const d = l.doors?.get?.(id) ?? null;
      const interId = "door:" + id;
      const it = l.getInter?.(interId) ?? (Array.isArray(l.inter) ? l.inter.find((o) => o.id === interId) : null) ?? null;
      const zone = d?.zone ? (l.def?.zones ?? []).find((z) => z.id === d.zone) ?? null : null;
      return {
        locId: l?.def?.id ?? null,
        doorId: id,
        interId,
        exists: Boolean(d),
        lock: d?.lock ?? null,
        breakable: d?.breakable ?? null,
        alarmId: d?.alarmId ?? null,
        zone: d?.zone ?? null,
        zoneType: zone?.type ?? null,
        zoneName: zone?.name ?? null,
        open: d?.open ?? null,
        unlocked: d?.unlocked ?? null,
        stuckOpen: d?.stuckOpen ?? null,
        inter: it
          ? {
            x: Number(it.x),
            z: Number(it.z),
            radius: Number.isFinite(Number(it.radius)) ? Number(it.radius) : 2.3,
            label: it.label ?? null,
            kind: it.kind ?? null,
            enabled: it.enabled ?? null,
            hidden: it.hidden ?? null,
          }
          : null,
      };
    }, doorId);
  } catch {
    return null;
  }
}

/**
 * 运行时选门（不写死建筑 / 门 id）。
 * 过滤：zoneType（door.zone → zone.type）、zoneNameIncludes、lock（精确）、lockPrefix、lockIsKey（钥匙类锁）、
 *       mustLocked（!unlocked）、breakable。返回 { ok, reason, doors[] }（按产品数据顺序，limit 截断）。
 */
export async function pickDoor(page, {
  zoneType = null,
  zoneNameIncludes = null,
  lock = null,
  lockPrefix = null,
  lockIsKey = false,
  mustLocked = false,
  breakable = null,
  limit = 20,
} = {}) {
  return page.evaluate((opt) => {
    const l = window.__game?.loc;
    if (!l) return { ok: false, reason: "no-scene", doors: [] };
    const zones = new Map((l.def?.zones ?? []).map((z) => [z.id, z]));
    const out = [];
    for (const d of l.doors?.values?.() ?? []) {
      const zone = d.zone ? zones.get(d.zone) ?? null : null;
      if (opt.zoneType && zone?.type !== opt.zoneType) continue;
      if (opt.zoneNameIncludes && !String(zone?.name ?? "").includes(opt.zoneNameIncludes)) continue;
      if (opt.lock && d.lock !== opt.lock) continue;
      if (opt.lockPrefix && !String(d.lock ?? "").startsWith(opt.lockPrefix)) continue;
      if (opt.lockIsKey && !/^(?:RoomKey|VipKey|safe_)/.test(String(d.lock ?? ""))) continue;
      if (opt.mustLocked && d.unlocked) continue;
      if (opt.breakable !== null && Boolean(d.breakable) !== Boolean(opt.breakable)) continue;
      const interId = "door:" + d.id;
      const it = l.getInter?.(interId) ?? (Array.isArray(l.inter) ? l.inter.find((o) => o.id === interId) : null) ?? null;
      if (!it || it.enabled === false || it.hidden === true) continue;
      out.push({
        doorId: d.id,
        interId,
        lock: d.lock ?? null,
        breakable: d.breakable ?? null,
        alarmId: d.alarmId ?? null,
        zone: d.zone ?? null,
        zoneType: zone?.type ?? null,
        zoneName: zone?.name ?? null,
        open: d.open,
        unlocked: d.unlocked,
        stuckOpen: d.stuckOpen,
        x: Number(it.x),
        z: Number(it.z),
        radius: Number.isFinite(Number(it.radius)) ? Number(it.radius) : 2.3,
        label: it.label ?? null,
      });
      if (out.length >= opt.limit) break;
    }
    return { ok: out.length > 0, reason: out.length ? null : "no-matching-door", doors: out };
  }, { zoneType, zoneNameIncludes, lock, lockPrefix, lockIsKey, mustLocked, breakable, limit })
    .catch(() => ({ ok: false, reason: "eval-err", doors: [] }));
}

/** 读门菜单（复用 multi-option）：DOM + 产品模型（含 blocked / missingTool）。 */
export async function readDoorMenu(page, interId) {
  const [dom, model] = await Promise.all([readMenuPrompt(page), readMenuModel(page, interId)]);
  return { dom, model };
}

/**
 * 订阅 `doorOpened` 事件 + patch `loc.noise`（记录调用）。
 * 「走哪条路径」用 doorOpened.method；「无声响警报」用 noise 调用计数（破门 force 才 noise）。
 */
export async function installDoorObserver(page) {
  try {
    return await page.evaluate(() => {
      const l = window.__game?.loc;
      const bus = window.__game?.bus;
      if (!l || !bus || typeof bus.on !== "function") return { installed: false, reason: "no-loc-or-bus" };
      const store = (window.__rnDoor = window.__rnDoor ?? { opened: [], noise: [] });
      if (store.__subscribed) return { installed: true, reason: "already" };
      const off = bus.on("doorOpened", (p) => {
        store.opened.push({ at: Date.now(), method: p?.method ?? null, doorId: p?.door?.id ?? null });
      });
      const orig = typeof l.noise === "function" ? l.noise.bind(l) : null;
      if (orig) {
        l.noise = (x, z, radius, kind, by) => {
          store.noise.push({ at: Date.now(), x, z, radius, kind });
          return orig(x, z, radius, kind, by);
        };
      }
      store.__subscribed = true;
      store.__off = [off];
      return { installed: true, reason: null, noisePatched: Boolean(orig) };
    });
  } catch {
    return { installed: false, reason: "eval-err" };
  }
}

/** 读 doorOpened / noise 观察结果（未安装返回 null）。 */
export async function readDoorEvents(page) {
  return page.evaluate(() => {
    const s = window.__rnDoor;
    if (!s) return null;
    return {
      opened: s.opened.slice(-8),
      openedCount: s.opened.length,
      noise: s.noise.slice(-8),
      noiseCount: s.noise.length,
    };
  }).catch(() => null);
}

/** 读玩家当前所在 zone（进入室内的权威判据；loc.def.id 恒 roam 不切）。
 *  kind 必须与目标 zone 的 kind 一致：外门 → "building"，室内房间门 → "room"（否则 zoneAt 返回父建筑而非房间）。 */
export async function readZoneAt(page, kind = "building") {
  return page.evaluate((k) => {
    const l = window.__game?.loc;
    const ch = l?.player;
    if (!l || !ch) return null;
    const z = typeof l.zoneAt === "function" ? l.zoneAt(ch.x, ch.z, k) : null;
    return { zoneId: z?.id ?? null, zoneKind: z?.kind ?? null, zoneType: z?.type ?? null, zoneName: z?.name ?? null, x: Number(ch.x), z: Number(ch.z) };
  }, kind).catch(() => null);
}

/**
 * 站到**指定**门并正对（成熟算法 + 目标专属确认）。
 *
 * ① `stand.resolveStand`（= findStand[TP + interactionBlock 判据] + tpToPoint 落点强校验 + faceWithPrompt）；
 * ② **精确正对目标门位置** `faceTarget(target)`——所有门 label 都是「门」，`faceWithPrompt` 的标签匹配
 *    **无法区分门**（实测隐患：可能正对隔壁门，按 E 会打错门）；
 * ③ **目标门 id 专属确认** `readInReach(doorInter)`（产品 `interactionBlock`）——`inReach=true` 才算站到目标门。
 * 返回 { ok, stand, reach, target, reason }。
 */
/**
 * 门锚点：从产品数据推导「门外/门内退一步」的站位与朝向（不写死坐标、不扫 12 方向）。
 *
 * 产品事实（源码实读）：
 *   - 交互物 `door:<id>` 的 (x,z) = 门矩形中心，radius 由 `loc.defaultInteractRadius(it)` 给出
 *     （city 2.3 / 其他 2.4 / 车库手动门另有参数；location.ts:2545-2554、core/data/security.ts:22）
 *   - `DoorDef` **没有法线字段**（core/world/defs.ts:148-178）：法线 = 门矩形**薄轴**；
 *     `yaw` 门在 `turnSolid` 后带 `solid.rot`，按同一变换旋转（location.ts:713-716）
 *   - 朝向由产品 `loc.faceInteractYaw(ch, it)` 给出（内含 `nearestInteractPoint` 的「门扇中心线最近点、内侧收 0.18m」，
 *     location.ts:2586-2646），等价于 `atan2(dx, dz)`——**不是** Unity 的 `atan2(y, x)`
 */
export async function doorAnchor(page, doorId) {
  if (!doorId) return { ok: false, reason: "no-door-id" };
  try {
    return await page.evaluate((id) => {
      const l = window.__game?.loc;
      if (!l) return { ok: false, reason: "no-scene" };
      const interId = "door:" + id;
      const it = (typeof l.getInter === "function" ? l.getInter(interId) : null)
        ?? l.interById?.get?.(interId) ?? null;
      const d = l.doors?.get?.(id) ?? null;
      const s = d?.solid ?? null;
      if (!s) return { ok: false, reason: "no-door-solid", hasInter: Boolean(it) };
      const cx = Number.isFinite(Number(it?.x)) ? Number(it.x) : (s.x0 + s.x1) / 2;
      const cz = Number.isFinite(Number(it?.z)) ? Number(it.z) : (s.z0 + s.z1) / 2;
      let nx, nz, halfThick, halfSpan;
      let yawed = false;
      if (s.rot) {
        yawed = true;
        const o = s.rot;
        const ax = { x: o.cos, z: -o.sin }; // 长轴
        const bx = { x: o.sin, z: o.cos };  // 短轴
        if (o.hx >= o.hz) { nx = bx.x; nz = bx.z; halfThick = o.hz; halfSpan = o.hx; }
        else { nx = ax.x; nz = ax.z; halfThick = o.hx; halfSpan = o.hz; }
      } else {
        const w = s.x1 - s.x0;
        const h = s.z1 - s.z0;
        if (w >= h) { nx = 0; nz = 1; halfThick = h / 2; halfSpan = w / 2; }
        else { nx = 1; nz = 0; halfThick = w / 2; halfSpan = h / 2; }
      }
      let radiusSource = "fallback";
      let R = Number(it?.radius);
      if (typeof l.defaultInteractRadius === "function" && it) {
        const v = Number(l.defaultInteractRadius(it));
        if (Number.isFinite(v) && v > 0) { R = v; radiusSource = "defaultInteractRadius"; }
      }
      if (!Number.isFinite(R) || R <= 0) { R = 2.3; radiusSource = "const"; }
      return {
        ok: true,
        doorId: id,
        interId,
        center: { x: cx, z: cz },
        n: { x: nx, z: nz },
        halfThick: +halfThick.toFixed(3),
        halfSpan: +halfSpan.toFixed(3),
        R: +R.toFixed(3),
        radiusSource,
        yawed,
        y0: Number.isFinite(Number(s.y0)) ? Number(s.y0) : null,
      };
    }, doorId);
  } catch (e) {
    return { ok: false, reason: "eval-error:" + String(e?.message ?? e).slice(0, 80) };
  }
}

/** 由锚点生成候选：±法线 × 3 档退距，加两侧切向 ±0.5m（门口杂物/门框）。 */
export function doorCandidates(anchor, { standoff } = {}) {
  if (!anchor?.ok) return [];
  const { center, n, halfThick, R } = anchor;
  const off0 = Number.isFinite(Number(standoff)) ? Number(standoff) : Math.min(1.2, Math.max(0.8, R * 0.45));
  const offs = [off0, +(off0 * 0.8).toFixed(2), +(off0 * 0.6).toFixed(2)];
  const tx = n.z;
  const tz = -n.x;
  const out = [];
  for (const sign of [1, -1]) {
    const side = sign > 0 ? "+N" : "-N";
    for (const off of offs) {
      out.push({ side, kind: "normal", off, x: center.x + n.x * sign * (halfThick + off), z: center.z + n.z * sign * (halfThick + off) });
    }
    const bx = center.x + n.x * sign * (halfThick + off0);
    const bz = center.z + n.z * sign * (halfThick + off0);
    for (const t of [0.5, -0.5]) {
      out.push({ side, kind: "tangent", off: off0, x: bx + tx * t, z: bz + tz * t });
    }
  }
  return out.map((c) => ({ ...c, x: +c.x.toFixed(3), z: +c.z.toFixed(3) }));
}

/** 用产品 `loc.faceInteractYaw` 正对门（写 view.yaw + 读回校验）。 */
export async function faceDoor(page, doorId) {
  const r = await page.evaluate((id) => {
    const l = window.__game?.loc;
    const pl = l?.player;
    const it = typeof l?.getInter === "function" ? l.getInter("door:" + id) : null;
    if (!l || !pl || !it) return { ok: false, reason: "no-inter" };
    const yaw = typeof l.faceInteractYaw === "function" ? l.faceInteractYaw({ x: pl.x, z: pl.z }, it) : null;
    return { ok: Number.isFinite(yaw), yaw: Number.isFinite(yaw) ? yaw : null };
  }, doorId).catch(() => ({ ok: false, reason: "eval-error" }));
  if (!r.ok) return r;
  let back = null;
  let err = null;
  // 产品每帧可能用相机重算 yaw → 写入后读回校验，最多重试 3 次
  for (let i = 0; i < 3; i += 1) {
    await page.evaluate((v) => {
      const vw = window.__view;
      const pl = window.__game?.loc?.player;
      if (vw && "yaw" in vw) vw.yaw = v;
      if (pl) pl.yaw = v;
    }, r.yaw);
    await page.waitForTimeout(140 + i * 80);
    back = await page.evaluate(() => { return window.__view?.yaw ?? null; }).catch(() => null);
    err = Number.isFinite(back) ? Math.abs(Math.atan2(Math.sin(back - r.yaw), Math.cos(back - r.yaw))) : null;
    if (err !== null && err < 0.15) break;
  }
  return { ok: err !== null && err < 0.15, yaw: r.yaw, back, err };
}

/**
 * 快路径：锚点候选逐个 TP → 正对 → 产品判据确认（`interactionBlock`，与 UI 同一把尺子）。
 * needZone: { id, kind } 时额外要求 `zoneAt === id`（进室内）。
 */
export async function tryDoorCandidates(page, doorId, { needZone = null, standoff } = {}) {
  const anchor = await doorAnchor(page, doorId);
  if (!anchor.ok) return { ok: false, reason: "anchor:" + (anchor.reason ?? "unknown"), anchor, tried: [] };
  let cands = doorCandidates(anchor, { standoff });
  // 要进室内时先用 zoneAt 探两侧，把「内侧」排到第一个候选（否则要试完外侧 5 个才轮到）
  if (needZone?.id) {
    const probe = await page.evaluate((s) => {
      const l = window.__game?.loc;
      const at = (sx, sz) => {
        try { return l?.zoneAt?.(sx, sz, s.kind)?.id ?? null; } catch { return null; }
      };
      return {
        plus: at(s.cx + s.nx * s.off, s.cz + s.nz * s.off),
        minus: at(s.cx - s.nx * s.off, s.cz - s.nz * s.off),
      };
    }, { cx: anchor.center.x, cz: anchor.center.z, nx: anchor.n.x, nz: anchor.n.z, off: anchor.halfThick + 0.9, kind: needZone.kind }).catch(() => null);
    if (probe) {
      const inside = probe.plus === needZone.id && probe.minus !== needZone.id ? "+N"
        : (probe.minus === needZone.id && probe.plus !== needZone.id ? "-N" : null);
      if (inside) {
        cands = [...cands.filter((c) => c.side === inside), ...cands.filter((c) => c.side !== inside)];
      }
    }
  }
  const tried = [];
  for (const c of cands) {
    const y = await readGroundY(page, c.x, c.z);
    if (y === null) { tried.push({ ...c, g: "no-ground" }); continue; }
    // TP 前先过产品 grid 支撑/水域/胶囊碰撞预检，再走成熟 tpToPoint 单次校验。
    const check = await precheckStandPoint(page, { x: c.x, z: c.z, y });
    if (!check.ok) { tried.push({ ...c, g: `precheck:${check.reason}` }); continue; }
    const tp = await tpToPoint(page, check.point, { tolX: 1.5, tolZ: 1.5, tolY: 1.6 });
    if (!tp.ok) { tried.push({ ...c, g: "tp:" + (tp.reason ?? "fail") }); continue; }
    const face = await faceDoor(page, doorId);
    const reach = await readInReach(page, "door:" + doorId);
    const zone = needZone ? await readZoneAt(page, needZone.kind) : null;
    const zoneOk = needZone ? zone?.zoneId === needZone.id : true;
    tried.push({ ...c, inReach: reach.inReach === true, valid: reach.valid !== false, zoneId: zone?.zoneId ?? null, face: face.ok === true });
    if (reach.valid !== false && reach.inReach === true && zoneOk) {
      return { ok: true, mode: "anchor", anchor, point: check.point, face, reach, zone, tried };
    }
  }
  return { ok: false, reason: "no-candidate", anchor, tried };
}

export async function standAtDoor(page, doorInter) {
  const live = await readInteractable(page, doorInter);
  const target = live ?? { id: doorInter, label: "门" };
  // 快路径：按门法线算锚点（候选 2~6 个），失败才回退 resolveStand 的方向扫描
  const doorId = String(doorInter).startsWith(DOOR_INTER_PREFIX) ? String(doorInter).slice(DOOR_INTER_PREFIX.length) : null;
  if (doorId) {
    const fast = await tryDoorCandidates(page, doorId);
    if (fast.ok) return { ok: true, mode: "anchor", stand: fast, reach: fast.reach, target, anchor: fast.anchor };
  }
  const stand = await resolveStand(page, target);
  if (!stand.ok) return { ok: false, reason: `stand:${stand.reason}` };
  await faceTarget(page, target).catch(() => {}); // 精确正对目标门位置（标签「门」无法区分门）
  const reach = await readInReach(page, doorInter);
  if (!reach.valid) return { ok: false, reason: `oracle-invalid: readInReach（${reach.reason}）`, stand, reach };
  if (!reach.inReach) return { ok: false, reason: "not-in-reach-of-target-door", stand, reach };
  return { ok: true, stand, reach, target };
}

/** 读某点的产品地面高度（grid.groundAt）；无场景/非有限值返回 null。 */
export async function readGroundY(page, x, z) {
  return page.evaluate(({ px, pz }) => {
    const l = window.__game?.loc;
    const gy = typeof l?.grid?.groundAt === "function" ? l.grid.groundAt(px, pz) : null;
    return Number.isFinite(Number(gy)) ? Number(gy) : null;
  }, { px: x, pz: z }).catch(() => null);
}

/**
 * 穿过门进入室内：**候选点 TP + 成熟算法判据确认**。
 *
 * 复用（不重造）：
 *   - 候选生成同 `packages/precise-interact.findStand`（dists 围绕交互半径 R、degOffsets 围绕 target.yaw）；
 *   - 落点走 `start.tpToPoint`（车外/落地/非水域/非游泳强校验）；
 *   - 朝向走 `stand.faceTarget`（**正对门**，写 view.yaw + 读回校验）；
 *   - **确认走成熟判据** `stand.readInReach`（产品 `interactionBlock`）——与 findStand 同一把尺子，
 *     再加 `zoneAt === door.zone`（要门**内侧**）。
 * 门 zone 的 kind 必须按 zone 查（外门 building / 室内房间门 room），否则 zoneAt 只返回父建筑（实测）。
 * 返回 { ok, point, zone, zoneKind, reach, tried }。
 */
export async function enterThroughDoor(page, door) {
  const interId = door?.interId ?? ("door:" + door?.doorId);
  const live = await readInteractable(page, interId);
  const target = live ?? { id: interId, x: Number(door?.x), z: Number(door?.z), radius: Number(door?.radius ?? 2.3), label: door?.label ?? "门" };
  const cx = Number(target?.x);
  const cz = Number(target?.z);
  if (!Number.isFinite(cx) || !Number.isFinite(cz)) return { ok: false, reason: "no-door-inter", tried: [] };
  const R = Number.isFinite(Number(target.radius)) ? Number(target.radius) : 2.3;
  const zoneKind = await page.evaluate((zoneId) => {
    const l = window.__game?.loc;
    const z = (l?.def?.zones ?? []).find((x) => x.id === zoneId);
    return z?.kind ?? "building";
  }, door.zone).catch(() => "building");
  const needZone = { id: door.zone, kind: zoneKind };
  const tried = [];
  // ① 锚点候选（±N × 3 档退距 + 切向，内侧优先）
  const fast = await tryDoorCandidates(page, door.doorId, { needZone });
  if (fast.ok) return { ok: true, mode: "anchor", point: fast.point, zone: fast.zone, zoneKind, reach: fast.reach, tried: fast.tried, anchor: fast.anchor };
  tried.push(...(fast.tried ?? []).map((t) => ({ ...t, phase: "anchor" })));
  if (fast.reason) tried.push({ phase: "anchor-fail", reason: fast.reason });
  // ② 兜底：只调退距（更近/更远），不再扫 12 个方向（法线方向已由锚点确定）
  for (const off of [Math.max(0.6, R * 0.25), R * 0.65, Math.max(0.4, R * 0.18)]) {
    const r = await tryDoorCandidates(page, door.doorId, { needZone, standoff: off });
    if (r.ok) return { ok: true, mode: `anchor-off:${off}`, point: r.point, zone: r.zone, zoneKind, reach: r.reach, tried: [...tried, ...(r.tried ?? [])], anchor: r.anchor };
    tried.push(...(r.tried ?? []).map((t) => ({ ...t, phase: `anchor-off:${off}` })));
  }
  return { ok: false, reason: "no-anchor-candidate", zoneKind, tried };
}

export { KEY_LOCK_RE };
