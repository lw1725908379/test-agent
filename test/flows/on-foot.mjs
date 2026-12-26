/**
 * on-foot：确保角色在场景里处于步行态（不在载具上）。
 *
 * 背景：`gm.guide.reset` 不清账号车库；若 `player.vehicleUid` 指向一台租用载具，
 * 进场景时服务端会按 `vehicle: account.player.vehicleUid` 直接把角色生成在驾驶位
 * （server/gamesvr/room.ts:2212）。步行用例需要先下车。
 *
 * 产品事实：`tools.teleport` 在改坐标前会 `loc.leaveSeat(ch)`（core/systems/tools.ts:671），
 * 所以「实时读出生点 → GM TP 过去」本身就会把角色从车里放下来，不需要按键做下车动作；
 * 载具留在原地，账号的 vehicleUid 不变（下次进场景仍会以车生成，故每次进场景后都要跑）。
 */
import { tpToPoint, precheckStandPoint } from "./start.mjs";

/** 读步行相关状态 + 实时出生点（loc.def.spawns.player[0]）。 */
export async function readFootState(page) {
  return page.evaluate(() => {
    const l = window.__game?.loc;
    const p = l?.player;
    const spawn = l?.def?.spawns?.player?.[0] ?? null;
    const num = (v) => (Number.isFinite(Number(v)) ? +Number(v).toFixed(2) : null);
    return {
      loc: l?.def?.id ?? null,
      vehicle: Boolean(p?.vehicle),
      swimming: Boolean(p?.swimming),
      grounded: p?.grounded ?? null,
      pos: p ? { x: num(p.x), y: num(p.y), z: num(p.z) } : null,
      spawn: spawn ? { x: num(spawn.x), y: num(spawn.y), z: num(spawn.z) } : null,
    };
  }).catch(() => null);
}

/**
 * 若在载具上，实时查出生点并 TP 过去（TP 会先 leaveSeat，等价越过下车动作）。
 * @returns {Promise<{ok:boolean, how?:string, reason?:string, before?:object, after?:object, tp?:object, ms?:number}>}
 */
export async function ensureOnFoot(page, { timeoutMs = 8_000, pollMs = 300 } = {}) {
  const before = await readFootState(page);
  if (!before) return { ok: false, reason: "no-state" };
  if (!before.loc) return { ok: false, reason: "no-scene" };
  if (!before.vehicle) return { ok: true, how: "already", before };
  if (!before.spawn) return { ok: false, reason: "no-spawn", before };

  const spawnPoint = {
    x: before.spawn.x,
    z: before.spawn.z,
    y: before.spawn.y ?? before.pos?.y ?? 0,
  };
  // 出生点是产品 loc.def.spawns.player[0]；先过产品 grid 预检，再复用 tpToPoint 做落地/非水域/已下车校验。
  const check = await precheckStandPoint(page, spawnPoint);
  if (!check.ok) return { ok: false, reason: `spawn-stand:${check.reason}`, before, after: before };
  const tp = await tpToPoint(page, check.point, { tolX: 1.5, tolZ: 1.5, tolY: 1.2 });
  const t0 = Date.now();
  let st = before;
  while (Date.now() - t0 < timeoutMs) {
    st = await readFootState(page);
    if (st && !st.vehicle && st.grounded !== false) {
      return { ok: true, how: "spawn-tp", before, after: st, tp, ms: Date.now() - t0 };
    }
    await page.waitForTimeout(pollMs).catch(() => undefined);
  }
  return { ok: false, reason: `still-in-vehicle(${JSON.stringify(st?.pos ?? null)})`, before, after: st, tp, ms: Date.now() - t0 };
}
