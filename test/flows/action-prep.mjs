/**
 * action-prep：动作有效性用例（ROW-040/041 系列）的统一「起点归一」前置。
 *
 * 顺序（任一步失败 → skip data-precondition，不判产品失败）：
 * 1. 统一输入守护 `guardPrecheck`：地图加载完成（非 pending）→ 松开残留按键 → 清遮挡 → 输入活性。
 * 2. 实时查开阔点（`findOpenSpot`，不写死坐标）+ GM TP 到该点（落点在车外）。
 *
 * 需要传入 `test`（用于 `test.skip`）与 `testInfo`（写 annotation）。
 * 返回的 `guard` 含各门禁耗时/原因，写进 steps 供报告聚合与超时校准。
 */
import { tpToPoint } from "./start.mjs";
import { findOpenSpot } from "./open-spot.mjs";
import { guardMapGate, guardInputGate } from "./guard.mjs";
import { ensureStanding, readOcclusion, clearOcclusion } from "./input.mjs";

export async function prepareOpenSpot(page, {
  test, testInfo,
  minClearance = Number(process.env.RN_MIN_CLEARANCE || process.env.RN040_MIN_CLEARANCE || 6),
  floorClearance = Number(process.env.RN_MIN_CLEARANCE_FLOOR || 5),
  // 移动类用例预留行程：开阔点净空必须 ≥ runwayMeters + runwayMargin，否则走到一半会撞墙
  runwayMeters = 0,
  runwayMargin = 1.5,
  reason = "action-prep",
} = {}) {
  const note = (name, ok, detail) => testInfo.annotations.push({ type: "text-check", description: `${name}: ${ok ? "ok" : "miss"} | ${detail}` });
  const reserve = Math.max(0, Number(runwayMeters) || 0);
  const needClearance = reserve > 0 ? Math.max(minClearance, reserve + Math.max(0, Number(runwayMargin) || 0)) : minClearance;
  const needFloor = reserve > 0 ? Math.max(floorClearance, needClearance - 1) : floorClearance;

  // ① 地图门禁（非 pending）+ 松键；输入门禁放到 TP 之后，避免起点在 NPC 旁时世界菜单导致误判
  const mapGate = await guardMapGate(page, { test, testInfo, reason });
  note("地图就绪", true, `非 pending；mapMs=${mapGate.map.ms} stableFor=${mapGate.map.stableFor}ms`);

  // 开阔点可能被动态车辆/交互物临时占用（TP 过去出现世界菜单）→ 换点重试，最多 4 次
  const excluded = [];
  let spot = null;
  let tp = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const found = await findOpenSpot(page, {
      minClearance: needClearance,
      floorClearance: needFloor,
      exclude: excluded,
      log: (r) => console.log(`[open-spot] ${JSON.stringify({
        ok: r.ok, reason: r.reason ?? null, source: r.source ?? null, point: r.point ?? null,
        clearance: r.clearance ?? null, degraded: r.degraded === true, waterY: r.waterY ?? null, tried: (r.tried ?? []).slice(0, 6), queriedAt: r.queriedAt ?? null,
      })}`),
    });
    if (!found.ok) { spot = found; break; }
    spot = found;
    tp = await tpToPoint(page, found.point, { tolX: 2, tolZ: 2.5, tolY: 1.2 });
    if (!tp.ok) { excluded.push({ x: found.point.x, z: found.point.z, r: 8 }); continue; }
    const occ = await readOcclusion(page);
    if (occ.blocked) {
      // 可能是上一条残留（先尝试清一次），也可能是点位被车辆/交互物占用（清不掉）→ 换点
      const cleared = await clearOcclusion(page, { maxRounds: 3 });
      if (!cleared.ok) {
        note("开阔点占位", false, `(${found.point.x}, ${found.point.z}) 遮挡无法清除（promptMenu=${occ.promptMenu} panels=${occ.panels} uiPanels=${occ.uiPanels} overlays=${occ.overlays.length}），换点重试 ${attempt + 1}`);
        excluded.push({ x: found.point.x, z: found.point.z, r: 8 });
        continue;
      }
    }
    break;
  }
  if (!spot?.ok) test.skip(true, `data-precondition: 找不到开阔地点（场景/站位 open-spot 未命中：${spot?.reason ?? "unknown"}；tried=${JSON.stringify((spot?.tried ?? []).slice(0, 5))}）`);
  note("开阔点", !spot.degraded, `实时查 source=${spot.source} point=(${spot.point.x}, ${spot.point.z}, y=${spot.point.y}) clearance=${spot.clearance}m（需求 ≥${needClearance}m${reserve > 0 ? `，含移动预留 ${reserve}m+${runwayMargin}m` : ""}）${spot.degraded ? `（降级：<${needClearance}m，floor=${spot.floorClearance ?? needFloor}m）` : ""} candidates=${spot.counts?.candidates ?? "?"} excluded=${excluded.length} queriedAt=${spot.queriedAt}`);
  if (!tp?.ok) test.skip(true, `data-precondition: 起点 TP 失败（场景/起点归一 tpToPoint reason=${tp?.reason ?? "no-tp"}）`);

  // ② TP 之后：清遮挡 + 输入活性（此时已离开交互半径，不会有世界菜单）
  const inputGate = await guardInputGate(page, { test, testInfo, reason });
  note("输入就绪", true, `occlusion=${inputGate.occlusion.rounds}轮/${inputGate.occlusion.ms}ms alive=${inputGate.alive.moved}m/${inputGate.alive.ms}ms`);

  const stance = await ensureStanding(page);
  note("姿态归一", stance.ok, `crouched ${stance.before?.crouched}→${stance.pressed ? "已按 C 恢复站立" : "本就站立"}（${stance.ms}ms）`);
  if (!stance.ok) test.skip(true, `data-precondition: 姿态归一失败（environment：仍为蹲姿，crouched=${stance.after?.crouched}）`);

  const guard = { ...mapGate, ...inputGate, totalMs: (mapGate.mapMs ?? 0) + (inputGate.inputMs ?? 0) };
  return { guard, spot, tp, stance, note };
}
