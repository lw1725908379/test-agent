/**
 * vehicle-case：G2（租车 / 驾驶 / 碰撞 / 后备箱 / 车库 / 分部位枪击）状态读取、输入与 GM setup 封装。
 *
 * 产品事实（源码实读，`D:\codes\redname` @ 47d35716ec，2026-12-16）：
 *   - VehicleEnt 关键字段：`id/uid/def/x/y/z/yaw/speed/lat/yawRate/steer/hp/destroyed/owner/locked/driver/passengers/
 *     trunk/trunkCash/cargo/cargoCap/panelDamage/shotDamage/radio/siren/roll/pitch/parkedKey`
 *     （`core/world/vehicle.ts:305-352`、`core/world/entities.ts` VehicleEnt、`core/systems/trunk.ts:52-106`）。
 *   - 上下车：`boardVehicle` / `exitVehicle`（`core/systems/boarding.ts:43`、`core/systems/trunk.ts:21`）；
 *     **下车需长按** `LEAVE_HOLD_SEC = 0.8`（`core/world/vehicle.ts:701`），**上车后 0.3s 内禁止下车**
 *     （`LEAVE_BLOCK_AFTER_ENTER_SEC`，同文件 702）——用例表写「按 F 下车瞬间完成」与源码不一致。
 *   - 载具键位（`core/data/controls.ts:88-97`）：carForward=KeyW、carBackward=KeyS、carLeft=KeyA、carRight=KeyD、
 *     handbrake=Space、**siren=KeyQ**（用例表写 N）、radioNext=BracketRight；改键存 `localStorage["robrun.keymap.v1"]`。
 *   - 后备箱：`registerBox("trunk")` + `openPanel(g,"trunk",{vehicle,tab})`，tab ∈ `trunk|cargo`
 *     （`core/systems/trunk.ts:52-106`）；货物装载受 `cargoCap` 与 `CARGO_LOAD_REACH` 约束（同文件 106,231-238）。
 *   - 车库/召车：`recallOwnedVehicle` / `selectVehicle` / `returnRental` / `grantVehicle`
 *     （`core/systems/garage.ts:190-296`）；召车会掉车内物品与货物（`VEHICLE_SUMMON_WARNING`，同文件 51）；
 *     停回时 `ov.hp = v.destroyed ? 100 : Math.max(20, v.hp)`、`ov.shotDamage = v.destroyed ? 0 : v.shotDamage`
 *     （同文件 485-487）——对应用例「召回后 hp 至少保留 20」。
 *   - **部件损坏开关当前关闭**：`COLLISION_PANEL_DAMAGE = false`、`SHOT_PANEL_DAMAGE = false`
 *     （`core/world/vehiclePanels.ts:44-48`，注释写明「临时开关」）。因此「射灯/门/前盖/保险杠破损→脱落」「碰撞撞松后再射」
 *     在当前构建**不会发生**，相关用例只能记录实际表现 / needs-human，不得写成通过。
 *   - GM：`gmSpawnVehicle`（`core/systems/tools.ts:386`，在身边空地刷车、不上锁、上一辆 GM 空车会被收走）、
 *     `gmVehicles()` 列表、`gmVehicleDurability()` 只读耐久面板；**没有**设置车辆 HP / 修复 / 翻车回正 / 重置部件损坏的 GM。
 *
 * 约束：
 *   - 本文件只读产品状态 + 发真实输入 + GM setup；不改产品、不改断言口径。
 *   - 输入 helper 假定调用方已通过 `flows/guard.mjs` 的 `act()` / `guardPrecheck()` 门禁。
 *   - 联机下 `g.loc.vehicles` 为同步副本；最终判据以服务端权威回执为准，HUD 只作可见性证据。
 */
import fs from "node:fs";
import path from "node:path";
import { pollUntil } from "./poll.mjs";
import { gmSpawnVehicle } from "./gm.mjs";

export { gmSpawnVehicle };

/** 下车长按秒数（`core/world/vehicle.ts:701`）。 */
export const LEAVE_HOLD_SEC = 0.8;
/** 上车后禁止下车的冷却秒数（`core/world/vehicle.ts:702`）。 */
export const LEAVE_BLOCK_AFTER_ENTER_SEC = 0.3;

/** 载具相关默认键位（`core/data/controls.ts:75-97`）。 */
export const VEHICLE_KEY_DEFAULTS = Object.freeze({
  carForward: "KeyW",
  carBackward: "KeyS",
  carLeft: "KeyA",
  carRight: "KeyD",
  handbrake: "Space",
  siren: "KeyQ",
  radioNext: "BracketRight",
  vehicle: "KeyF",
  interact: "KeyE",
});

const PANELS_TS = path.resolve(import.meta.dirname, "../../../redname/game/src/core/world/vehiclePanels.ts");
const VEHICLE_TS = path.resolve(import.meta.dirname, "../../../redname/game/src/core/world/vehicle.ts");

/** 从产品源码读取车身配件锚点（VEHICLE_ACCESS_ANCHORS 的 trunk 坐标），避免在 flow 写死车尾偏移。 */
function readTrunkAnchors() {
  try {
    const src = fs.readFileSync(VEHICLE_TS, "utf8");
    const map = new Map();
    const re = /^\s*([a-z0-9_]+):\s*\{[^\n]*?trunk:\s*\[\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\]/gm;
    let m;
    while ((m = re.exec(src)) !== null) {
      map.set(m[1], { tx: Number(m[2]), ty: Number(m[3]), tz: Number(m[4]) });
    }
    return map;
  } catch {
    return new Map();
  }
}
let trunkAnchorsCache = null;
function trunkAnchors() {
  if (!trunkAnchorsCache) trunkAnchorsCache = readTrunkAnchors();
  return trunkAnchorsCache;
}

/**
 * 计算产品 `trunkPoint(v)` 等价的车尾/前备箱站位（`core/world/vehicle.ts:645-663`）：
 * - 车型有 VEHICLE_ACCESS_ANCHORS 时按 `anchor.trunk` 的 z（及 tx 横向）推导；
 * - 无锚点按车身长度 `phys.body[2]/2 + 0.6` 推导，占位尺寸取源码 HALF_LEN=2.2。
 * 不在 flow 写死固定 -2.4；返回 {x,z,source,localX,localZ}。
 */
export function trunkPointForVehicle(car) {
  if (!car || car.x == null || car.z == null) return null;
  const anchor = car.model ? trunkAnchors().get(car.model) : null;
  const physBody = Array.isArray(car.physBody) ? car.physBody : null;
  const hw = physBody && Number.isFinite(physBody[0]) ? physBody[0] / 2 : 1.0;
  const hl = physBody && Number.isFinite(physBody[2]) ? physBody[2] / 2 : 2.2;
  let lx = 0;
  let lz = -(hl + 0.6);
  let source = "physBody-fallback";
  if (anchor) {
    source = `VEHICLE_ACCESS_ANCHORS:${car.model}`;
    if (Math.abs(anchor.tx) > 0.3) {
      lx = Math.sign(anchor.tx) * (Math.max(hw, Math.abs(anchor.tx)) + 0.6);
      lz = anchor.tz;
    } else if (anchor.tz > 0) {
      lz = anchor.tz;
    } else {
      lz = anchor.tz;
    }
  }
  const cos = Math.cos(car.yaw ?? 0);
  const sin = Math.sin(car.yaw ?? 0);
  return {
    x: +(car.x + lx * cos + lz * sin).toFixed(2),
    z: +(car.z - lx * sin + lz * cos).toFixed(2),
    localX: lx, localZ: lz, source,
  };
}

/**
 * 读产品「部件损坏临时开关」当前值（源码常量）。
 * 返回 `{ ok, collision, shot, source }`；读不到返回 ok:false，由调用方按 data-precondition 处理。
 * 用途：开关关闭时，部件破损/脱落类用例必须记录实际表现或 needs-human，不得判 passed。
 */
export function readPanelDamageSwitches() {
  try {
    const src = fs.readFileSync(PANELS_TS, "utf8");
    const pick = (name) => {
      const m = new RegExp(`export const ${name}\\s*=\\s*(true|false)`).exec(src);
      return m ? m[1] === "true" : null;
    };
    const collision = pick("COLLISION_PANEL_DAMAGE");
    const shot = pick("SHOT_PANEL_DAMAGE");
    return { ok: collision !== null && shot !== null, collision, shot, source: PANELS_TS };
  } catch (err) {
    return { ok: false, collision: null, shot: null, source: PANELS_TS, error: String(err?.message ?? err).slice(0, 160) };
  }
}

/** 读本机改键（`robrun.keymap.v1`）。 */
export async function readKeymap(page) {
  return page.evaluate(() => {
    try { return JSON.parse(window.localStorage?.getItem("robrun.keymap.v1") || "{}") ?? {}; } catch { return {}; }
  }).catch(() => ({}));
}

/** 解析载具动作键：改键优先，其次默认键；Mouse* 返回 null。 */
export async function resolveVehicleKey(page, action) {
  const km = await readKeymap(page);
  const code = String(km?.[action] ?? VEHICLE_KEY_DEFAULTS[action] ?? "");
  if (!code || code.startsWith("Mouse")) return null;
  const k = /^Key([A-Z])$/.exec(code);
  if (k) return k[1].toLowerCase();
  const d = /^Digit(\d)$/.exec(code);
  if (d) return d[1];
  if (code === "Space") return " ";
  if (code === "ShiftLeft" || code === "ShiftRight") return "Shift";
  if (code === "ControlLeft" || code === "ControlRight") return "Control";
  if (code === "AltLeft" || code === "AltRight") return "Alt";
  return code;
}

/**
 * 读载具完整状态（客户端副本）+ 车内/后备箱/部件损坏/姿态/电台警笛字段。
 * 返回 `{ ok, reason?, source, remote, player, vehicles, byUid, riding }`。
 */
export async function readVehicleCaseState(page) {
  return page.evaluate(() => {
    const g = window.__game ?? null;
    const loc = g?.loc ?? null;
    const pl = loc?.player ?? null;
    if (!loc || !pl) return { ok: false, reason: "no-scene", source: "client-replica", remote: Boolean(g?.remote) };
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
    const vehicles = (loc.vehicles ?? []).map((v) => ({
      id: v.id ?? null,
      uid: v.uid ?? null,
      defId: v.def?.id ?? null,
      name: v.def?.name ?? null,
      model: v.def?.model ?? null,
      physBody: Array.isArray(v.def?.phys?.body) ? v.def.phys.body.map(Number) : null,
      owner: v.owner ?? null,
      locked: v.locked ?? null,
      x: num(v.x), y: num(v.roadY !== undefined ? v.roadY + (v.alt ?? 0) : v.y), z: num(v.z),
      yaw: num(v.yaw),
      speed: num(v.speed), lat: num(v.lat), yawRate: num(v.yawRate), steer: num(v.steer),
      roll: num(v.roll), pitch: num(v.pitch),
      hp: num(v.hp), destroyed: v.destroyed === true,
      driver: v.driver ? { id: v.driver.id ?? null, kind: v.driver.kind ?? null } : null,
      passengers: (v.passengers ?? []).map((p) => (p ? { id: p.id ?? null } : null)),
      cargo: (v.cargo ?? []).map((c) => (c ? { id: c.id ?? null, n: num(c.n) } : null)),
      cargoCap: num(v.cargoCap),
      trunkSlots: (v.trunk?.slots ?? []).map((s) => (s ? { id: s.id ?? null, n: num(s.n) } : null)),
      trunkCash: num(v.trunkCash?.n),
      panelDamage: num(v.panelDamage),
      shotDamage: num(v.shotDamage),
      radio: v.radio === undefined ? null : num(v.radio),
      siren: v.siren === true,
      parkedKey: v.parkedKey ?? null,
    }));
    // GM 刷出的车辆 uid 可能为 null（多辆并存时不能只按 uid 反查，否则会误选第一辆 uid=null 的车）。
    const pv = pl.vehicle ?? null;
    const riding = pv ? (vehicles.find((v) => (pv.id != null ? v.id === pv.id : v.uid === pv.uid)) ?? null) : null;
    return {
      ok: true,
      source: "client-replica",
      remote: Boolean(g?.remote),
      player: {
        id: pl.id ?? null,
        identity: g?.p?.identity ?? null,
        x: num(pl.x), y: num(pl.y), z: num(pl.z), yaw: num(pl.yaw),
        inVehicle: Boolean(pl.vehicle),
        vehicleUid: pl.vehicle?.uid ?? null,
        cargo: pl.cargo ? { id: pl.cargo.id ?? null } : null,
        hp: num(pl.hp), alive: pl.alive === true,
      },
      vehicles,
      riding,
    };
  }).catch((err) => ({ ok: false, reason: `eval-error: ${String(err?.message ?? err).slice(0, 160)}`, source: "client-replica" }));
}

/** 轮询载具状态直到谓词命中（统一走 flows/poll.mjs）。谓词必须先判 `s.ok`。 */
export async function waitForVehicleState(page, predicate, opts = {}) {
  return pollUntil(() => readVehicleCaseState(page), predicate, { label: "vehicle-state", timeoutMs: 10_000, pollMs: 200, ...opts });
}

/** 一行中文摘要，供 steps / run.log 记录（不参与判定）。 */
export function describeVehicleState(state) {
  if (!state?.ok) return `vehicle-state 不可用（${state?.reason ?? "unknown"}）`;
  const v = state.riding ?? state.vehicles?.[0] ?? null;
  if (!v) return "场景内无载具";
  return [
    `uid=${v.uid}`, `def=${v.defId}`, `hp=${v.hp}`, `destroyed=${v.destroyed}`,
    `speed=${v.speed}`, `roll=${v.roll}`, `pitch=${v.pitch}`,
    `driver=${v.driver?.id ?? "-"}`, `passengers=${(v.passengers ?? []).filter(Boolean).length}`,
    `cargo=${(v.cargo ?? []).length}/${v.cargoCap ?? "-"}`,
    `trunk=${(v.trunkSlots ?? []).filter(Boolean).length}`, `trunkCash=${v.trunkCash}`,
    `panel=${v.panelDamage}`, `shot=${v.shotDamage}`, `radio=${v.radio}`, `siren=${v.siren}`,
  ].join(" ");
}

/** 按住载具键 ms 毫秒（加速/转向/手刹）；finally 保证不卡键。 */
export async function holdVehicleKey(page, action, ms) {
  const key = await resolveVehicleKey(page, action);
  if (!key) return { ok: false, reason: `no-key:${action}` };
  await page.keyboard.down(key);
  try { await page.waitForTimeout(ms); } finally { await page.keyboard.up(key); }
  return { ok: true, action, key, ms };
}

/** 短按载具键（切电台 / 警笛 / 上车）。 */
export async function pressVehicleKey(page, action, { settleMs = 200 } = {}) {
  const key = await resolveVehicleKey(page, action);
  if (!key) return { ok: false, reason: `no-key:${action}` };
  await page.keyboard.press(key);
  await page.waitForTimeout(settleMs);
  return { ok: true, action, key };
}

/**
 * 下车：长按**交互键** ≥ LEAVE_HOLD_SEC。
 *
 * 产品事实（`core/world/vehicle.ts:696-698`）：「原版 Get Out（交互键）= 先按住 0.5 s…本作调优为 0.8 s；
 * 松手取消，中心进度环；上车后 0.3 s 内这次输入被忽略。**F 键不经这 0.8 s，也不再直接下车**」。
 * 2026-12-16 实测：长按 F（vehicle 键）不下车，长按 E（interact 键）1.2s 正常下车。
 * 上车后 0.3s 内会被产品忽略，调用方需自行保证间隔。
 */
export async function exitVehicle(page, { holdMs = Math.ceil(LEAVE_HOLD_SEC * 1000) + 250 } = {}) {
  const key = await resolveVehicleKey(page, "interact");
  if (!key) return { ok: false, reason: "no-key:interact" };
  await page.keyboard.down(key);
  try { await page.waitForTimeout(holdMs); } finally { await page.keyboard.up(key); }
  return { ok: true, key, holdMs, requiredMs: LEAVE_HOLD_SEC * 1000 };
}

/** 上车：短按 vehicle 键（需已站在车门侧站位，见 flows/vehicle-stand.mjs）。 */
export async function boardVehicleByKey(page, { settleMs = 300 } = {}) {
  return pressVehicleKey(page, "vehicle", { settleMs });
}
