/**
 * open-spot：实时查「任意开阔地点」（不写死坐标），供动作有效性用例（ROW-040/041 系列）做起点归一。
 *
 * 判据全部来自产品网格（只读）：
 * - 地面：loc.grid.groundAt(x,z) 有效，且高于水面 def.waterY + 0.2（非水域）
 * - 不被挡：loc.grid.circleBlocked(x,z,radius) === false
 * - 开阔度：8 方向 × 步长采样到 minClearance（默认 6m）
 * - 非屋顶/上层遮挡：loc.grid.supportY(x,z,groundY) 不高于地面 + 0.5
 *
 * 交互半径避让（默认开启）：候选点与任意 def.inter 的距离必须 > (inter.radius ?? 3.4) + 0.6，
 * 否则标记 near-inter:<id> 跳过（allowNearInter=true 可关闭）。原因：进入交互半径且无面板时产品会自动弹出世界菜单，菜单会吞按键。
 *
 * 候选点（实时，按优先级）：
 * 1. `loc.def.spawns.*`（每个 key 前 3 个；`preferKey` 提到最前）
 * 2. 当前角色位置
 * 3. `loc.def.inter`（排除 exit/door）四周 ±2m 偏移点（最多 24 个交互点）
 *
 * 降级：先按 minClearance 找；全不满足时按 floorClearance（默认 5m）再找一轮，
 * 命中则返回 `degraded:true`（调用方应把它当 info/miss 标注，但仍可继续跑）。
 *
 * 返回 { ok, point, source, clearance, degraded, tried[], counts, waterY, queriedAt }；
 * tried 保留逐点判定过程，便于在日志里确认是实时查询而非硬编码。
 */
export async function findOpenSpot(page, {
  minClearance = 6, floorClearance = 5, step = 0.5, radius = 0.35,
  preferKey = null, maxCandidates = 80, allowNearInter = false, exclude = [], log = null,
} = {}) {
  const res = await page.evaluate(({ minClearance, floorClearance, step, radius, preferKey, maxCandidates, allowNearInter, exclude }) => {
    const g = window.__game;
    const l = g?.loc;
    const def = l?.def;
    const gr = l?.grid;
    const pl = l?.player;
    if (!def || !gr) return { ok: false, reason: "no-scene-or-grid", tried: [] };
    const waterY = Number.isFinite(def.waterY) ? def.waterY : -Infinity;

    // —— 候选收集（按优先级） ——
    const cands = [];
    const seen = new Set();
    const push = (x, z, yaw, source) => {
      const nx = Number(x);
      const nz = Number(z);
      if (!Number.isFinite(nx) || !Number.isFinite(nz)) return;
      const key = `${Math.round(nx * 2)}:${Math.round(nz * 2)}`;
      if (seen.has(key)) return;
      seen.add(key);
      cands.push({ x: nx, z: nz, yaw: Number(yaw ?? 0), source });
    };
    const sp = def.spawns ?? {};
    const keys = preferKey ? [preferKey, ...Object.keys(sp).filter((k) => k !== preferKey)] : Object.keys(sp);
    for (const k of keys) {
      const arr = Array.isArray(sp[k]) ? sp[k] : null;
      if (!arr) continue;
      for (const p of arr.slice(0, 3)) push(p.x, p.z, p.yaw, `spawns.${k}`);
    }
    if (pl) push(pl.x, pl.z, pl.yaw, "player-pos");
    const inters = Array.isArray(def.inter) ? def.inter.slice(0, 24) : [];
    for (const it of inters) {
      if (it.kind === "exit" || it.kind === "door") continue;
      const id = it.id ?? it.label ?? "?";
      for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) push(it.x + dx, it.z + dz, 0, `inter:${id}@${dx},${dz}`);
      if (cands.length >= maxCandidates) break;
    }
    // 排除已知被占用的点（动态车辆/交互菜单会把开阔点变成 prompt-menu）
    const filtered = exclude.length ? cands.filter((c) => !exclude.some((e) => Math.hypot(e.x - c.x, e.z - c.z) <= (e.r ?? 8))) : cands;
    const limited = filtered.slice(0, maxCandidates);

    // —— 交互半径表（避让用）——
    // 实测：角色进入交互半径且无面板时，产品会自动弹出世界菜单（lenny radius=3.4），
    // 菜单会吞按键 → 输入类用例失真。所以候选点必须离所有交互物 > radius + 0.6。
    const interList = (Array.isArray(def.inter) ? def.inter : [])
      .map((it) => ({
        id: it.id ?? it.label ?? "?",
        x: Number(it.x),
        z: Number(it.z),
        radius: Number.isFinite(Number(it.radius)) ? Number(it.radius) : 3.4,
      }))
      .filter((it) => Number.isFinite(it.x) && Number.isFinite(it.z));
    const nearestInter = (x, z) => {
      let best = null;
      for (const it of interList) {
        const d = Math.hypot(it.x - x, it.z - z);
        if (!best || d < best.dist) best = { id: it.id, dist: d, radius: it.radius };
      }
      return best;
    };

    // —— 逐候选判定（clearance 只算到 minClearance） ——
    const dirs = [];
    for (let i = 0; i < 8; i += 1) {
      const a = (i * Math.PI) / 4;
      dirs.push([Math.sin(a), Math.cos(a)]);
    }
    const tried = [];
    for (const c of limited) {
      const x = c.x;
      const z = c.z;
      const gy = gr.groundAt(x, z);
      if (!Number.isFinite(gy)) { tried.push({ source: c.source, x: +x.toFixed(2), z: +z.toFixed(2), ok: false, reason: "no-ground" }); continue; }
      if (!allowNearInter) {
        const near = nearestInter(x, z);
        if (near && near.dist <= near.radius + 0.6) {
          tried.push({
            source: c.source, x: +x.toFixed(2), z: +z.toFixed(2), ok: false,
            reason: "near-inter:" + near.id + "(" + near.dist.toFixed(1) + "m<=" + near.radius + "+0.6)",
          });
          continue;
        }
      }
      if (gy <= waterY + 0.2) { tried.push({ source: c.source, x: +x.toFixed(2), z: +z.toFixed(2), ok: false, reason: "water" }); continue; }
      if (gr.circleBlocked(x, z, radius)) { tried.push({ source: c.source, x: +x.toFixed(2), z: +z.toFixed(2), ok: false, reason: "blocked" }); continue; }
      let clearance = minClearance;
      for (const [dx, dz] of dirs) {
        for (let d = step; d <= minClearance + 1e-6; d += step) {
          if (gr.circleBlocked(x + dx * d, z + dz * d, radius)) { clearance = Math.min(clearance, d - step); break; }
        }
      }
      const sup = typeof gr.supportY === "function" ? gr.supportY(x, z, gy) : gy;
      const roofed = Number.isFinite(sup) && sup > gy + 0.5;
      tried.push({ source: c.source, x: +x.toFixed(2), z: +z.toFixed(2), y: +gy.toFixed(2), clearance: +clearance.toFixed(2), roofed, ok: false, reason: null });
    }

    const pick = (threshold) => {
      let best = null;
      for (let i = 0; i < tried.length; i += 1) {
        const t = tried[i];
        if (t.reason || t.roofed) continue;
        if (!Number.isFinite(t.clearance) || t.clearance < threshold) continue;
        if (!best || t.clearance > best.clearance) best = t;
        if (t.clearance >= minClearance) break; // 首选就是满开阔度
      }
      return best;
    };

    const strict = pick(minClearance);
    if (strict) {
      strict.ok = true;
      return {
        ok: true, point: { x: strict.x, z: strict.z, y: strict.y, yaw: limited.find((c) => c.source === strict.source)?.yaw ?? 0 },
        source: strict.source, clearance: strict.clearance, degraded: false,
        tried: tried.slice(0, 20), counts: { candidates: limited.length, tried: tried.length },
        waterY, queriedAt: new Date().toISOString(),
      };
    }
    const degraded = pick(floorClearance);
    if (degraded) {
      degraded.ok = true;
      return {
        ok: true, point: { x: degraded.x, z: degraded.z, y: degraded.y, yaw: 0 },
        source: degraded.source, clearance: degraded.clearance, degraded: true, floorClearance,
        tried: tried.slice(0, 20), counts: { candidates: limited.length, tried: tried.length },
        waterY, queriedAt: new Date().toISOString(),
      };
    }
    return {
      ok: false, reason: "no-open-spot", degraded: false, floorClearance,
      tried: tried.slice(0, 20), counts: { candidates: limited.length, tried: tried.length },
      waterY, queriedAt: new Date().toISOString(),
    };
  }, { minClearance, floorClearance, step, radius, preferKey, maxCandidates, allowNearInter, exclude })
    .catch((e) => ({ ok: false, reason: `eval-err: ${String(e?.message ?? e).slice(0, 80)}`, tried: [] }));
  if (typeof log === "function") log(res);
  return res;
}
