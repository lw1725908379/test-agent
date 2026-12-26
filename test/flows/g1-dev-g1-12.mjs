/**
 * DEV-G1-12 / ROW-247：免疫期内溺水仍生效；巡警 AI 救援只记录实际表现。
 *
 * 产品：溺水 stamina=0 时每秒 -10HP，不受重生保护（`movement.ts`）。
 * `groundAt===\"water\"` 且 y≤0.02 进入游泳。
 */
import { tpToPoint } from "./start.mjs";
import { pollUntil } from "./poll.mjs";
import { readCombatState } from "./combat.mjs";

export async function findWaterAndTp(page) {
  const spot = await page.evaluate(() => {
    const loc = window.__game?.loc;
    const pl = loc?.player;
    if (!loc || !pl || typeof loc.groundAt !== "function") return { ok: false, reason: "no-groundAt" };
    const waterY = Number.isFinite(Number(loc.def?.waterY)) ? Number(loc.def.waterY) : 0;
    const tried = [];
    const w = Number(loc.def?.w ?? 0);
    const h = Number(loc.def?.h ?? 0);
    if (!(w > 0) || !(h > 0)) return { ok: false, reason: "no-map-size" };
    // roam 水域在地图上很稀疏（实测整图 20m 网格仅约 3/3600 格 groundAt==="water"）；环形射线容易整圈漏掉，
    // 改为整图网格扫描（步长 8m）收集水域候选，按到玩家距离排序取最近且未被碰撞占据的点。
    const candidates = [];
    for (let x = 4; x < w; x += 8) {
      for (let z = 4; z < h; z += 8) {
        let gnd = null;
        try { gnd = loc.groundAt(x, z, pl.y); } catch { gnd = null; }
        if (gnd !== "water") { if (tried.length < 4) tried.push({ x, z, gnd }); continue; }
        let blocked = false;
        try { blocked = Boolean(loc.grid?.circleBlocked?.(x, z, 0.35, waterY)); } catch { blocked = true; }
        if (blocked) { if (tried.length < 4) tried.push({ x, z, gnd, reason: "blocked" }); continue; }
        const dx = x - pl.x, dz = z - pl.z;
        candidates.push({ x, z, y: waterY, d: dx * dx + dz * dz });
      }
    }
    candidates.sort((a, b) => a.d - b.d);
    if (candidates.length) {
      const c = candidates[0];
      return { ok: true, x: +c.x.toFixed(2), z: +c.z.toFixed(2), y: waterY, r: Math.round(Math.sqrt(c.d)), count: candidates.length, tried };
    }
    return { ok: false, reason: "no-water", tried };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 80) }));
  if (!spot.ok) return spot;
  // 目标点为产品 groundAt 判定的水域且未被碰撞占据；复用 tpToPoint 显式允许落水（setup 验证溺水/游泳）。
  const tp = await tpToPoint(page, { x: spot.x, z: spot.z, y: spot.y ?? 0 }, { tolX: 2, tolZ: 2.5, tolY: 1.5, allowSwimming: true });
  const swim = await pollUntil(
    () => readCombatState(page),
    (s) => s?.ok && s.player?.swimming === true,
    { label: "swimming", timeoutMs: 8_000, pollMs: 150 },
  );
  return { ...spot, tp, swimming: swim.ok, last: swim.last };
}

export { readCombatState };
