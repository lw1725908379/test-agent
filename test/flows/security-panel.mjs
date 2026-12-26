/**
 * Security panel read/setup helpers for RN-1127-0132/0133.
 * Panel state comes from the live city_alarm interactor; menu state is read from
 * both the visible DOM and loc.menuOf so input is never inferred from a screenshot alone.
 */
import { computeStand } from "../../packages/precise-interact/index.mjs";
import { readMenuModel, readMenuPrompt } from "./multi-option.mjs";
import { faceWithPrompt, readInReach } from "./stand.mjs";
import { tpToPoint } from "./start.mjs";
import { listContainerCandidates, readCityCooldownState, waitLiveInter } from "./container.mjs";

export async function listSecurityPanels(page) {
  return page.evaluate(() => {
    const l = window.__game?.loc;
    const defs = Array.isArray(l?.def?.inter) ? l.def.inter : [];
    const out = [];
    for (const def of defs) {
      if (def?.kind !== "city_alarm" || !def["id"]) continue;
      const live = l?.getInter?.(def["id"])
        ?? (Array.isArray(l?.inter) ? l.inter.find((it) => it?.["id"] === def["id"]) : null);
      if (!live) continue;
      const rawAlarm = live.data?.alarm ?? def.data?.alarm;
      const y = (() => {
        try {
          const ground = Number(l?.grid?.groundAt?.(Number(def.x), Number(def.z)));
          if (Number.isFinite(ground)) return ground;
        } catch { /* use product height below */ }
        const fallback = Number(def.y ?? def.yOffset ?? 0.2);
        return Number.isFinite(fallback) ? fallback : null;
      })();
      out.push({
        id: String(def["id"]),
        kind: def.kind,
        label: def.label ?? live.label ?? null,
        x: Number(def.x),
        z: Number(def.z),
        y,
        yaw: Number.isFinite(Number(def.yaw)) ? Number(def.yaw) : null,
        radius: Number.isFinite(Number(def.radius ?? def.r)) ? Number(def.radius ?? def.r) : 1.6,
        zone: live.zone ?? def.zone ?? null,
        alarmId: live.data?.alarmId ?? def.data?.alarmId ?? live.zone ?? def.zone ?? null,
        alarm: typeof rawAlarm === "boolean" ? rawAlarm : null,
        repair: Number.isFinite(Number(live.data?.repair)) ? Number(live.data?.repair) : 0,
        data: live.data ? { ...live.data } : null,
      });
    }
    return out;
  }).catch(() => []);
}

export async function readSecurityPanel(page, id) {
  const panels = await listSecurityPanels(page);
  return panels.find((panel) => panel.id === String(id)) ?? null;
}

/** Same alarm group/building, fresh searchable container, and no server cooldown/open result. */
export async function listFreshContainersForPanel(page, panel) {
  const [containers, cooldownState, zones] = await Promise.all([
    listContainerCandidates(page),
    readCityCooldownState(page),
    page.evaluate(() => { return window.__game?.loc?.def?.zones ?? []; }).catch(() => []),
  ]);
  if (!Array.isArray(containers) || !cooldownState || !Array.isArray(zones)) {
    return { ok: false, reason: "container-or-cooldown-oracle-unavailable", containers: [] };
  }
  const zoneById = new Map(zones.map((zone) => [String(zone.id), zone]));
  const rootOf = (id) => {
    const key = String(id ?? "");
    if (!key) return null;
    return String(zoneById.get(key)?.parent ?? key);
  };
  const panelRoots = new Set([panel?.alarmId, panel?.zone].filter(Boolean).map(rootOf));
  const cooldowns = new Set(cooldownState.cooldowns);
  const fresh = await page.evaluate(({ candidates, cooldownKeys }) => {
    const l = window.__game?.loc;
    const keys = new Set(cooldownKeys);
    return candidates.filter((candidate) => {
      const target = candidate.target ?? candidate["id"];
      if (keys.has(candidate["id"]) || keys.has(String(target)) || keys.has(`city:${candidate["id"]}`) || keys.has(`city:${target}`)) return false;
      const live = l?.getInter?.(candidate["id"])
        ?? (Array.isArray(l?.inter) ? l.inter.find((item) => item?.["id"] === candidate["id"]) : null);
      return !live?.hidden && live?.enabled !== false && live?.data?.opened !== true && live?.data?.looted !== true;
    });
  }, { candidates: containers, cooldownKeys: [...cooldowns] }).catch(() => null);
  if (!Array.isArray(fresh)) return { ok: false, reason: "fresh-container-read-failed", containers: [] };
  const sameStore = fresh.filter((container) => {
    const root = rootOf(container.zone);
    return Boolean(root && panelRoots.has(root));
  }).sort((a, b) => Math.hypot(a.x - panel.x, a.z - panel.z) - Math.hypot(b.x - panel.x, b.z - panel.z));
  return { ok: sameStore.length > 0, reason: sameStore.length ? null : "no-fresh-container-in-panel-store", containers: sameStore };
}

/** Calculate only; caller decides whether to perform the single validated setup TP. */
export async function computeSecurityPanelStand(page, panel, { distance = 1.5 } = {}) {
  if (!panel?.id || !Number.isFinite(panel.x) || !Number.isFinite(panel.z)) {
    return { ok: false, reason: "panel-anchor-invalid", candidates: [] };
  }
  const result = await computeStand(page, panel, {
    dists: [distance],
    degOffsets: [0, 15, -15, 30, -30, 45, -45, 180],
    bodyRadius: 0.4,
    npcBodyRadius: 0.45,
  });
  const stand = result?.candidates?.find((candidate) => candidate.ok && candidate.d >= 1.5) ?? null;
  return { ...result, ok: Boolean(stand), reason: stand ? null : result?.reason ?? "no-safe-stand", stand };
}

/** Setup-only: measure distance from a world point to an interactable using live player height when needed. */
export async function distanceToTarget(page, target) {
  if (!target || !Number.isFinite(Number(target.x)) || !Number.isFinite(Number(target.z))) return null;
  return page.evaluate((t) => {
    const p = window.__game?.loc?.player;
    if (!p) return null;
    return +Math.hypot(Number(p.x) - Number(t.x), Number(p.z) - Number(t.z)).toFixed(2);
  }, target).catch(() => null);
}
/** One computed, collision-checked setup TP to the best eligible 1.5m approach. */
export async function prepareSecurityPanelMenu(page, panel, { distance = 1.5, computed: precomputed = null } = {}) {
  const computed = precomputed ?? await computeSecurityPanelStand(page, panel, { distance });
  if (!computed.ok) return { ok: false, reason: `no-safe-stand:${computed.reason ?? "unknown"}`, computed };
  const tp = await tpToPoint(page, computed.stand, { tolX: 0.35, tolZ: 0.35, tolY: 0.6 });
  if (!tp.ok) return { ok: false, reason: `tp:${tp.reason}`, computed, tp };
  const target = { id: panel.id, label: panel.label, x: panel.x, y: panel.y, z: panel.z, radius: panel.radius, yaw: panel.yaw };
  const face = await faceWithPrompt(page, target, { timeoutMs: 5_000 });
  if (!face.ok) return { ok: false, reason: `face:${face.reason ?? "no-prompt"}`, computed, tp, face };
  const menu = await readSecurityPanelMenu(page, panel);
  return { ok: menu.ready, reason: menu.ready ? null : "panel-menu-not-actionable", target, computed, tp, face, menu };
}

export async function readSecurityPanelMenu(page, panel) {
  const [currentPanel, reach, dom, model] = await Promise.all([
    readSecurityPanel(page, panel?.id),
    readInReach(page, panel?.id),
    readMenuPrompt(page),
    readMenuModel(page, panel?.id),
  ]);
  const domOptions = Array.isArray(dom?.options) ? dom.options : [];
  const modelOptions = Array.isArray(model?.options) ? model.options : [];
  // 产品世界菜单会渲染「E 停用 5 秒」（按键提示 + 读条时长），不再只有裸「停用」；
  // 与 security-observe.mjs 的 /\u505c\u7528/ 口径一致，按包含匹配而非全等。
  const isDisableText = (text) => /停用/.test(String(text ?? ""));
  const domDisable = domOptions.filter((option) => isDisableText(option.text));
  const modelDisable = modelOptions.filter((option) => isDisableText(option.text));
  const stopDom = domDisable.length === 1 ? domDisable[0] : null;
  const stopModel = modelDisable.length === 1 ? modelDisable[0] : null;
  const titleMatches = Boolean(panel?.label && String(dom?.title ?? "").includes(panel.label)
    && String(model?.title ?? "").includes(panel.label));
  const ready = Boolean(currentPanel?.id === panel?.id
    && currentPanel.alarm === false
    && reach?.valid && reach.inReach
    && dom?.open && titleMatches
    && domOptions.length === 1 && stopDom?.action === "use" && stopDom.selected && !stopDom.disabled
    && modelOptions.length === 1 && stopModel?.id === "use" && stopModel.blocked == null && !stopModel.missingTool);
  return {
    panelId: panel?.id ?? null,
    currentPanel,
    reach,
    dom,
    model,
    stopDom,
    stopModel,
    ready,
    hold: stopModel?.hold ?? null,
    seconds: stopModel?.seconds ?? null,
  };
}

export async function waitForSecurityPanel(page, id, predicate, { timeoutMs = 15_000, pollMs = 200 } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await readSecurityPanel(page, id);
    if (predicate(last)) return { ok: true, state: last, ms: Date.now() - started };
    await page.waitForTimeout(pollMs);
  }
  return { ok: false, state: last, ms: Date.now() - started };
}

/**
 * 只读步行路径规划（用于电箱 → 同店容器真实步行段；不 TP、不发输入）。
 * 联机客户端 g.remote=true 时产品用 1×1 占位 NavGrid（location.ts:642），loc.nav.findPath 恒为空，
 * 因此改走只读产品碰撞 oracle：
 *   1) computeStand（interactionBlock / resolveCircle / supportY / barrierBetween）选容器旁可交互站位；
 *   2) 页面内用 loc.grid.circleBlocked(x, z, bodyRadius, feetY) 做 0.4m 网格 A*，要求与玩家同层；
 *      规划窗口覆盖自动门（unlocked 且非 manualToggle，产品 stepDoors 在玩家靠近时自动移除门碰撞体），
 *      同步 evaluate 内临时摘除这些门 solid 并在 finally 还原；locked 门/手动门/车库门仍视为阻挡；
 *   3) 网格折线用同一 collision oracle 采样直线做贪心平滑，输出 [x,z] 折线供 walk-coach 真实键鼠跟踪；
 *      若启用门洞通行，返回折线实际穿过的 unlocked 门（id/中心/弧长 s），调用方用真实 E 开门后分段行走。
 * 返回 { ok, points, doors, start:[x,z], dest:[x,z], y, distance, stand, attempts } 或 { ok:false, reason }。
 */
export async function planWalkPathToTarget(page, target, { res = 0.4, margin = 14, bodyRadius = 0.35, maxStands = 6, from = null, passthroughUnlockedDoors = true } = {}) {
  // 容器交互物按分区流式懒实例化：TP 到附近后需等 l.getInter(id) 出现，computeStand 才有产品 oracle。
  const live = await waitLiveInter(page, target?.id, { timeoutMs: 3000 });
  if (!live) return { ok: false, reason: "target-not-live", trace: [], attempts: [], standCandidates: [] };
  const computed = await computeStand(page, target, {
    dists: [0.9, 1.0, 1.1, 1.2, 1.3, 1.4, 1.5],
    degOffsets: [0, 20, -20, 40, -40, 60, -60, 90, -90, 120, -120, 150, -150, 180],
    bodyRadius: 0.4,
    npcBodyRadius: 0.45,
  });
  const validStands = (computed?.candidates ?? []).filter((c) => c.ok)
    .sort((a, b) => Math.abs(Number(a.d) - 1.05) - Math.abs(Number(b.d) - 1.05) || (Number(a.score) || 0) - (Number(b.score) || 0));
  const stands = validStands.slice(0, maxStands);
  if (!stands.length) {
    return { ok: false, reason: `no-stand:${computed?.reason ?? "none"}`, trace: computed?.trace ?? [], attempts: [] };
  }
  const attempts = [];
  for (const stand of stands) {
    const plan = await page.evaluate(({ goal, origin, res: cellRes, margin: m, bodyRadius: br, allowDoorPassthrough }) => {
      const g = window.__game?.link?.g ?? window.__game;
      const l = g?.loc;
      const p = l?.player;
      const grid = l?.grid;
      if (!l || !p || typeof grid?.circleBlocked !== "function") return { ok: false, reason: "grid-unavailable" };
      const hasOrigin = Boolean(origin);
      const sx = hasOrigin ? Number(origin.x) : Number(p.x);
      const sz = hasOrigin ? Number(origin.z) : Number(p.z);
      const sy = hasOrigin ? Number(origin.y) : Number(p.y);
      const gy = Number(goal.y);
      if (![sx, sz, sy, Number(goal.x), Number(goal.z), gy].every(Number.isFinite)) return { ok: false, reason: "non-finite" };
      if (Math.abs(gy - sy) > 1.2) return { ok: false, reason: `floor-mismatch:${sy}->${gy}` };
      const feet = sy + 0.05;
      const x0 = Math.floor((Math.min(sx, goal.x) - m) / cellRes) * cellRes;
      const z0 = Math.floor((Math.min(sz, goal.z) - m) / cellRes) * cellRes;
      const cols = Math.ceil((Math.max(sx, goal.x) + m - x0) / cellRes) + 1;
      const rows = Math.ceil((Math.max(sz, goal.z) + m - z0) / cellRes) + 1;
      if (cols < 2 || rows < 2) return { ok: false, reason: `grid-invalid:${cols}x${rows}` };
      if (cols * rows > 90000) return { ok: false, reason: `grid-too-large:${cols}x${rows}` };
      const cellX = (i) => +(x0 + i * cellRes).toFixed(3);
      const cellZ = (j) => +(z0 + j * cellRes).toFixed(3);
      const toCell = (x, z) => [Math.max(0, Math.min(cols - 1, Math.round((x - x0) / cellRes))), Math.max(0, Math.min(rows - 1, Math.round((z - z0) / cellRes)))];
      // 自动门（unlocked 且非 manualToggle）在玩家靠近时由产品 stepDoors 打开并移除碰撞体；规划期临时从 grid 摘除
      // 与本次 bbox 相交的这类门 solid，同一同步 evaluate 的 finally 里原样 add 回去。locked/手动/车库门仍按实体阻挡。
      const bbox = { x0: x0 - cellRes, x1: x0 + cols * cellRes, z0: z0 - cellRes, z1: z0 + rows * cellRes };
      const allDoors = l?.doors instanceof Map ? [...l.doors.values()] : [];
      // 主城玩家门禁是手动 E 开关（location.ts bucketWalkers：city 玩家不自动穿门）；只有显式启用门洞通行
      // （调用方随后用真实 E 开门）才把 unlocked 非 manualToggle 门临时视为可通过。
      const autoDoors = allowDoorPassthrough ? allDoors.filter((d) => Boolean(d) && !d.open && d.unlocked && !d.manualToggle && Boolean(d.solid)
        && d.solid.x1 >= bbox.x0 && d.solid.x0 <= bbox.x1 && d.solid.z1 >= bbox.z0 && d.solid.z0 <= bbox.z1) : [];
      const removedSolids = [];
      for (const d of autoDoors) {
        try { grid.remove(d.solid); removedSolids.push(d.solid); } catch { /* ignore */ }
      }
      const blocked = (x, z) => Boolean(grid.circleBlocked(x, z, br, feet));
      try {
      const free = new Uint8Array(cols * rows);
      for (let j = 0; j < rows; j += 1) {
        for (let i = 0; i < cols; i += 1) free[j * cols + i] = blocked(cellX(i), cellZ(j)) ? 0 : 1;
      }
      const snapFree = (ci, cj, maxRing = 12) => {
        if (free[cj * cols + ci]) return [ci, cj];
        for (let r = 1; r <= maxRing; r += 1) {
          for (let dj = -r; dj <= r; dj += 1) {
            for (let di = -r; di <= r; di += 1) {
              if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
              const ni = ci + di;
              const nj = cj + dj;
              if (ni >= 0 && nj >= 0 && ni < cols && nj < rows && free[nj * cols + ni]) return [ni, nj];
            }
          }
        }
        return null;
      };
      const [si0, sj0] = toCell(sx, sz);
      const [gi0, gj0] = toCell(goal.x, goal.z);
      const sSnap = snapFree(si0, sj0);
      const gSnap = snapFree(gi0, gj0);
      if (!sSnap || !gSnap) return { ok: false, reason: `snap-failed:${sSnap ? "goal" : "start"}` };
      const sIdx = sSnap[1] * cols + sSnap[0];
      const tIdx = gSnap[1] * cols + gSnap[0];
      const N = cols * rows;
      const gScore = new Float32Array(N).fill(Infinity);
      const fScore = new Float32Array(N).fill(Infinity);
      const prev = new Int32Array(N).fill(-1);
      const closed = new Uint8Array(N);
      const heapI = []; const heapF = [];
      const heapPush = (idx, f) => {
        let i = heapI.length; heapI.push(idx); heapF.push(f);
        while (i > 0) {
          const parent = (i - 1) >> 1;
          if (heapF[parent] <= heapF[i]) break;
          [heapI[parent], heapI[i]] = [heapI[i], heapI[parent]];
          [heapF[parent], heapF[i]] = [heapF[i], heapF[parent]];
          i = parent;
        }
      };
      const heapPop = () => {
        const topI = heapI[0];
        const lastI = heapI.pop(); const lastF = heapF.pop();
        if (heapI.length) {
          heapI[0] = lastI; heapF[0] = lastF;
          let i = 0;
          for (;;) {
            const l = 2 * i + 1;
            const r = l + 1;
            let m = i;
            if (l < heapI.length && heapF[l] < heapF[m]) m = l;
            if (r < heapI.length && heapF[r] < heapF[m]) m = r;
            if (m === i) break;
            [heapI[m], heapI[i]] = [heapI[i], heapI[m]];
            [heapF[m], heapF[i]] = [heapF[i], heapF[m]];
            i = m;
          }
        }
        return topI;
      };
      const heur = (idx) => {
        const ci = idx % cols;
        const cj = Math.floor(idx / cols);
        const dx = Math.abs(ci - gSnap[0]);
        const dz = Math.abs(cj - gSnap[1]);
        return Math.max(dx, dz) + 0.4142 * Math.min(dx, dz);
      };
      const DIRS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.4142], [1, -1, 1.4142], [-1, 1, 1.4142], [-1, -1, 1.4142]];
      gScore[sIdx] = 0; fScore[sIdx] = heur(sIdx);
      heapPush(sIdx, fScore[sIdx]);
      let found = false;
      while (heapI.length) {
        const cur = heapPop();
        if (closed[cur]) continue;
        closed[cur] = 1;
        if (cur === tIdx) { found = true; break; }
        const ci = cur % cols;
        const cj = Math.floor(cur / cols);
        for (const [di, dj, cost] of DIRS) {
          const ni = ci + di;
          const nj = cj + dj;
          if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
          const nIdx = nj * cols + ni;
          if (!free[nIdx] || closed[nIdx]) continue;
          if (di && dj && (free[cj * cols + ni] === 0 || free[nj * cols + ci] === 0)) continue;
          const ng = gScore[cur] + cost;
          if (ng < gScore[nIdx]) {
            gScore[nIdx] = ng; prev[nIdx] = cur;
            fScore[nIdx] = ng + heur(nIdx);
            heapPush(nIdx, fScore[nIdx]);
          }
        }
      }
      if (!found) return { ok: false, reason: `no-path:${cols}x${rows}` };
      const raw = [];
      for (let c = tIdx; c !== -1; c = prev[c]) raw.push([c % cols, Math.floor(c / cols)]);
      raw.reverse();
      const pts = raw.map(([i, j]) => [cellX(i), cellZ(j)]);
      pts[0] = [+sx.toFixed(2), +sz.toFixed(2)];
      pts[pts.length - 1] = [+Number(goal.x).toFixed(2), +Number(goal.z).toFixed(2)];
      const clearLine = (a, b) => {
        const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const n = Math.max(1, Math.ceil(d / 0.2));
        for (let k = 0; k <= n; k += 1) {
          const x = a[0] + ((b[0] - a[0]) * k) / n;
          const z = a[1] + ((b[1] - a[1]) * k) / n;
          if (blocked(x, z)) return false;
        }
        return true;
      };
      const smooth = [pts[0]];
      let i = 0;
      while (i < pts.length - 1) {
        let j = pts.length - 1;
        for (; j > i + 1; j -= 1) if (clearLine(pts[i], pts[j])) break;
        smooth.push(pts[j]); i = j;
      }
      const distance = Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]);
      if (smooth.length < 2 || distance < 0.6) return { ok: false, reason: `too-close:${distance.toFixed(2)}`, distance: +distance.toFixed(2) };
      // 找出平滑折线真正穿过的可开门（主城玩家需真实 E 开门）：按门 OBB 采样相交，记录弧长 s 供调用方分段行走/开门。
      const crossings = [];
      for (const door of autoDoors) {
        const solid = door.solid;
        const rot = solid.rot || null;
        const dcx = rot ? rot.cx : (solid.x0 + solid.x1) / 2;
        const dcz = rot ? rot.cz : (solid.z0 + solid.z1) / 2;
        const halfW = rot ? rot.hx : (solid.x1 - solid.x0) / 2;
        const halfT = rot ? rot.hz : (solid.z1 - solid.z0) / 2;
        const sinR = rot ? Number(rot.sin ?? 0) : 0;
        const cosR = rot ? Number(rot.cos ?? 1) : 1;
        let walkedLen = 0;
        let hitS = null;
        for (let k = 1; k < smooth.length && hitS === null; k += 1) {
          const ax = smooth[k - 1][0];
          const az = smooth[k - 1][1];
          const bx = smooth[k][0];
          const bz = smooth[k][1];
          const segLen = Math.hypot(bx - ax, bz - az);
          const steps = Math.max(1, Math.ceil(segLen / 0.1));
          for (let t = 0; t <= steps; t += 1) {
            const px = ax + ((bx - ax) * t) / steps;
            const pz = az + ((bz - az) * t) / steps;
            const dx = px - dcx;
            const dz = pz - dcz;
            const u = dx * cosR + dz * sinR;
            const v = -dx * sinR + dz * cosR;
            if (Math.abs(u) <= halfW + 0.2 && Math.abs(v) <= halfT + 0.45) {
              hitS = walkedLen + (segLen * t) / steps;
              break;
            }
          }
          walkedLen += segLen;
        }
        if (hitS !== null) {
          // 门前安全停点：沿平滑折线在首个 OBB 命中点之前采样，按产品 doorReachPoint 几何 + 门交互三维视线
          // （doorReachBlocked：忽略目标门板/装饰/掩体）选最后一个“距离可达且无遮挡”的点，避免停在门框/墙体盲区或贴门过近导致无 prompt。
          const pointAtSmooth = (sTarget) => {
            let walked = 0;
            for (let k = 1; k < smooth.length; k += 1) {
              const ax = smooth[k - 1][0]; const az = smooth[k - 1][1];
              const bx = smooth[k][0]; const bz = smooth[k][1];
              const len = Math.hypot(bx - ax, bz - az);
              if (walked + len >= sTarget || k === smooth.length - 1) {
                const t = len > 0 ? Math.max(0, Math.min(1, (sTarget - walked) / len)) : 0;
                return [ax + (bx - ax) * t, az + (bz - az) * t];
              }
              walked += len;
            }
            return smooth[smooth.length - 1];
          };
          const reachPointFor = (px, pz) => {
            if (rot) {
              const rdx = px - dcx; const rdz = pz - dcz;
              const lx = rdx * cosR - rdz * sinR;
              const lz = rdx * sinR + rdz * cosR;
              const insetX = halfW >= halfT ? Math.max(0, halfW - 0.18) : 0;
              const insetZ = halfT > halfW ? Math.max(0, halfT - 0.18) : 0;
              const qx = Math.max(-insetX, Math.min(insetX, lx));
              const qz = Math.max(-insetZ, Math.min(insetZ, lz));
              return { x: dcx + qx * cosR + qz * sinR, z: dcz - qx * sinR + qz * cosR };
            }
            const insetX = halfW >= halfT ? Math.max(0, halfW - 0.18) : 0;
            const insetZ = halfT > halfW ? Math.max(0, halfT - 0.18) : 0;
            return { x: Math.max(dcx - insetX, Math.min(dcx + insetX, px)), z: Math.max(dcz - insetZ, Math.min(dcz + insetZ, pz)) };
          };
          const chestY = sy + 1.35;
          const doorCenterY = Number.isFinite(solid.y0) && Number.isFinite(solid.y1)
            ? (solid.y0 + solid.y1) / 2 : (Number.isFinite(solid.y0) ? solid.y0 + 1.3 : chestY);
          const ignore = (s) => s === solid || (!s.move && (s.tag === "miami:decor" || s.tag?.startsWith("miami:cover:") === true));
          let bestStop = null;
          for (let probe = Math.max(0, hitS - 0.15); probe >= Math.max(0, hitS - 4.2); probe -= 0.1) {
            const [px, pz] = pointAtSmooth(probe);
            if (blocked(px, pz)) continue;
            const rp = reachPointFor(px, pz);
            const dd = Math.hypot(rp.x - px, rp.z - pz);
            if (dd > 2.15 || dd < 0.75) continue;
            let clear = true;
            const rx = rp.x - px; const ry = doorCenterY - chestY; const rz = rp.z - pz;
            const rlen = Math.hypot(rx, ry, rz);
            if (rlen > 0.35 && typeof grid.raycast === "function") {
              try {
                clear = grid.raycast(px, chestY, pz, rx / rlen, ry / rlen, rz / rlen, rlen - 0.08, ignore, false, false, true) === null;
              } catch { clear = true; }
            }
            if (!clear) continue;
            bestStop = { s: probe, x: px, z: pz, dist: dd, reachX: rp.x, reachZ: rp.z };
            break;
          }
          crossings.push({
            id: door.id, targetId: `door:${door.id}`, label: "门",
            x: +dcx.toFixed(2), z: +dcz.toFixed(2),
            y: Number.isFinite(solid.y0) ? +solid.y0.toFixed(2) : +gy.toFixed(2),
            s: +hitS.toFixed(2),
            sStop: bestStop ? +bestStop.s.toFixed(2) : +Math.max(0, hitS - 0.7).toFixed(2),
            stop: bestStop ? { x: +bestStop.x.toFixed(2), z: +bestStop.z.toFixed(2), dist: +bestStop.dist.toFixed(2) } : null,
            face: bestStop ? { x: +bestStop.reachX.toFixed(2), z: +bestStop.reachZ.toFixed(2) } : null,
          });
        }
      }
      crossings.sort((a, b) => a.s - b.s);
      return {
        ok: true, reason: null, points: smooth, start: pts[0], dest: pts[pts.length - 1],
        y: +sy.toFixed(2), distance: +distance.toFixed(2), rawCells: raw.length, cols, rows,
        doors: crossings,
        stand: { x: Number(goal.x), y: gy, z: Number(goal.z), d: Number(goal.d) },
      };
      } finally {
        for (const s of removedSolids) { try { grid.add(s); } catch { /* ignore */ } }
      }
    }, { goal: stand, origin: from, res, margin, bodyRadius, allowDoorPassthrough: passthroughUnlockedDoors }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    attempts.push({ stand: { x: stand.x, z: stand.z, y: stand.y, d: stand.d }, ok: plan.ok, reason: plan.reason ?? null, distance: plan.distance ?? null, points: plan.points?.length ?? 0 });
    if (plan.ok) {
      return { ...plan, standCandidates: stands.map((c) => ({ x: c.x, z: c.z, y: c.y, d: c.d, score: c.score })), attempts };
    }
  }
  return { ok: false, reason: `no-path:${attempts.map((a) => a.reason).filter(Boolean).join("/") || "unknown"}`, attempts, standCandidates: stands };
}
