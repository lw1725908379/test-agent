import { pollUntil } from "./poll.mjs";
import { faceTarget } from "./stand.mjs";
import { readWorldMenuState } from "./multi-option.mjs";
import { tpToPoint } from "./start.mjs";

/**
 * 车辆站位解析（零常量：优先用产品运行时几何/碰撞判定预计算，再进行单次 GM TP）。
 *
 * 产品依据（world/vehicle.ts、core/world/location.ts、core/systems/boarding.ts）：
 * - `LocationSim.seatEntryPoint(ch, v, seat)` 按 `boardDoorLocal` 计算车门外站立点，
 *   并已完成“不压车体/不贴障碍/可支撑地面/非水域”校验；无合法落点返回 null。
 * - `boardReach(v)` 汽车=2m、直升机=3.4m，菜单可见还要求落点在车心 reach 内。
 * - 菜单 `enter` 需 `clearVehicleAccess`（头到门锚点视线无遮挡）与 `driveBlock` 通过。
 * - PC 端 `vehicleHints` 按相机朝向选焦点（render/main.ts → input.syncVehicleInteraction）：
 *   站位对齐后必须正对车门/车身，否则 `input.interaction` 为空（不是没有站位）。
 *
 * 流程：先在产品状态里算出唯一合法车门点（含碰撞/可达/视线检查）→ 复用 tpToPoint 单次 GM TP
 * → 正对车门 → 轮询产品菜单 `veh:<id>:door` 的 enter。不再循环 TP 试错。
 */
export async function findVehicleStandFor(page, { uid = null, defId = null } = {}, opts = {}) {
  const plan = await page.evaluate(({ uid, defId }) => {
    const g = window.__game;
    const l = g?.loc;
    const ch = l?.player;
    const gr = l?.grid;
    if (!l || !ch || !gr) return { ok: false, reason: "no-scene", trace: [] };
    const all = l.vehicles || [];
    let v = null;
    if (uid) {
      for (const veh of all) if (veh.uid === uid) { v = veh; break; }
    } else {
      let best = null;
      let bd = Infinity;
      for (const veh of all) {
        if (veh.def?.id !== defId) continue;
        const d = Math.hypot((veh.x ?? 0) - ch.x, (veh.z ?? 0) - ch.z);
        if (d < bd) { bd = d; best = veh; }
      }
      v = best;
    }
    if (!v) return { ok: false, reason: "no-vehicle", trace: [] };
    const dist2 = (ax, az, bx, bz) => (ax - bx) ** 2 + (az - bz) ** 2;
    const yOf = (veh) => (Number.isFinite(veh.roadY) ? veh.roadY + (veh.alt ?? 0) : (Number.isFinite(veh.y) ? veh.y : 0));
    const car = {
      id: v.id ?? null,
      uid: v.uid ?? null,
      defId: v.def?.id ?? null,
      name: v.def?.name ?? null,
      model: v.def?.model ?? null,
      x: Number.isFinite(v.x) ? +v.x.toFixed(2) : null,
      y: +yOf(v).toFixed(2),
      z: Number.isFinite(v.z) ? +v.z.toFixed(2) : null,
      yaw: +(v.yaw ?? 0).toFixed(3),
      destroyed: v.destroyed === true,
    };
    if (v.destroyed) return { ok: false, reason: "vehicle-destroyed", car, trace: [] };
    if (typeof l.seatEntryPoint !== "function") {
      return { ok: false, reason: "no-seat-entry-api", car, trace: [] };
    }
    const seats = v.def?.seats ?? [];
    if (!seats.length) return { ok: false, reason: "no-seats", car, trace: [] };
    const cos = Math.cos(v.yaw ?? 0);
    const sin = Math.sin(v.yaw ?? 0);
    const hw = v.def?.heli ? 1.0 : (Number.isFinite(v.def?.phys?.body?.[0]) ? v.def.phys.body[0] / 2 : 1.0);
    const anchorFor = (seatIdx) => {
      const s = seats[seatIdx];
      if (!s) return null;
      const sideSign = s.exitX < 0 ? 1 : -1;
      const lx = sideSign * (hw + 0.08);
      const lz = Number.isFinite(s.z) ? s.z : 0;
      return {
        x: v.x + lx * cos + lz * sin,
        y: yOf(v) + 1.05,
        z: v.z - lx * sin + lz * cos,
      };
    };
    const oppositeDoor = (seatIdx) => {
      const left = seats[seatIdx]?.exitX < 0;
      return seats.findIndex((s, i) => (i >> 1) === (seatIdx >> 1) && (s.exitX < 0) !== left);
    };
    const order = [0];
    const opp = oppositeDoor(0);
    if (opp >= 0 && !order.includes(opp)) order.push(opp);
    const reach = v.def?.heli ? 3.4 : 2;
    const trace = [];
    const candidates = [];
    for (const seatIdx of order) {
      const p = l.seatEntryPoint(ch, v, seatIdx);
      if (!p) {
        trace.push({ seat: seatIdx, ok: false, reason: "entry-blocked" });
        continue;
      }
      const dist = Math.hypot(p.x - v.x, p.z - v.z);
      if (dist > reach + 1e-6) {
        trace.push({ seat: seatIdx, ok: false, reason: `out-of-reach(d=${dist.toFixed(2)})`, point: p });
        continue;
      }
      if (typeof gr.circleBlocked === "function" && gr.circleBlocked(p.x, p.z, 0.35, p.y)) {
        trace.push({ seat: seatIdx, ok: false, reason: "stand-blocked", point: p });
        continue;
      }
      // 与 trunk.ts clearVehicleAccess 同口径：选用离玩家最近的前门锚点做视线检查（忽略车体本身）。
      const a0 = anchorFor(0);
      const a1 = seats.length > 1 ? anchorFor(1) : null;
      const anchor = a1 && dist2(p.x, p.z, a1.x, a1.z) < dist2(p.x, p.z, a0.x, a0.z) ? a1 : (a0 ?? anchorFor(seatIdx));
      const clear = anchor && typeof gr.clear === "function"
        ? gr.clear(p.x, p.y + 1.6, p.z, anchor.x, anchor.y, anchor.z, v.body)
        : true;
      if (!clear) {
        trace.push({ seat: seatIdx, ok: false, reason: "door-occluded", point: p, anchor });
        continue;
      }
      const candidate = {
        x: +p.x.toFixed(2),
        y: +p.y.toFixed(2),
        z: +p.z.toFixed(2),
        seat: seatIdx,
        face: { x: +anchor.x.toFixed(2), z: +anchor.z.toFixed(2) },
      };
      trace.push({ seat: seatIdx, ok: true, point: candidate });
      candidates.push(candidate);
    }
    if (!candidates.length) {
      return { ok: false, reason: trace.at(-1)?.reason ?? "no-entry-point", car, trace };
    }
    return { ok: true, car, vehicle: car, stand: candidates[0], face: candidates[0].face, candidates, trace };
  }, { uid, defId });

  if (!plan.ok) return { ok: false, stand: null, reason: plan.reason, car: plan.car ?? null, trace: plan.trace ?? [] };

  // 单次 GM TP：点位已通过产品 seatEntryPoint / 碰撞 / 视线预计算，复用成熟 tpToPoint 做落点校验。
  const arrival = await tpToPoint(page, plan.stand, { tolX: 1.0, tolZ: 1.0, tolY: 0.9 });
  if (!arrival.ok) {
    return {
      ok: false,
      stand: null,
      reason: `land-invalid(${arrival.reason})`,
      car: plan.car,
      trace: plan.trace,
    };
  }

  const targetPrefix = `veh:${plan.vehicle.id}:`;
  const menuState = async () => {
    const st = await readWorldMenuState(page);
    const enter = (st.options || []).find((o) => o.id === "enter") ?? null;
    const own = Boolean(st.open && String(st.id || "").startsWith(targetPrefix) && !String(st.id || "").endsWith(":trunk"));
    return { ...st, own, enter, okMenu: own && Boolean(enter) && !enter.disabled };
  };
  const menuWait = async () => pollUntil(menuState, (m) => m.okMenu, {
    label: `vehicle-stand-menu:${plan.vehicle.id}`, timeoutMs: opts.menuTimeoutMs ?? 2_500, pollMs: 150,
  });

  // 先面向车门锚点；若菜单未出现再面向车身中心（只转向，不再 TP）。
  const faceDoor = await faceTarget(page, plan.face, { tolerance: 0.08, maxRounds: 3 })
    .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  let waited = await menuWait();
  let face = faceDoor;
  if (!waited.ok) {
    face = await faceTarget(page, { x: plan.car.x, z: plan.car.z }, { tolerance: 0.08, maxRounds: 3 })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    waited = await menuWait();
  }
  const menu = waited.value ?? waited.last ?? null;
  if (!waited.ok) {
    const reason = menu?.enter?.disabled
      ? `enter-blocked`
      : (menu?.open && !menu.own ? `wrong-menu(${menu.id ?? "-"})` : "no-enter-menu");
    return {
      ok: false,
      stand: null,
      reason,
      car: plan.car,
      trace: plan.trace,
      landed: arrival.after,
      face: { door: faceDoor, used: face },
      menu,
    };
  }
  return {
    ok: true,
    stand: plan.stand,
    face,
    car: plan.car,
    vehicle: plan.vehicle,
    menu,
    landed: arrival.after,
    trace: plan.trace,
  };
}
