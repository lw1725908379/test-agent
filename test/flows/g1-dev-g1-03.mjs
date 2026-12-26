/**
 * DEV-G1-03 / ROW-238 专属：移动/蹲伏开火命中扣弹 + 半匣换弹守恒。
 *
 * 产品事实（`D:\codes\redname` @ 47d35716ec）：
 *   - 开火 `combat.ts:1240-1335`：`fireBlock`（civilian/surrendered/cuffed/vehicle/hidden/busy/safe）
 *     → `w.ammo--`（`infiniteAmmoFor==="mag"` 不扣）→ `lastShotT`。
 *   - 蹲姿是**按住** `intent.crouch`（`movement.ts:468-469`），不是切换。
 *   - 换弹弹匣式在 `commitU` 落弹并从背包扣备弹（`combat.ts:909-983`）。
 *   - GM `spawnBots("hostile")` 落在面前约 10m（`tools.ts:925-932`）；`isGmBot` 是 WeakSet，页面侧用 botId/非玩家角色识别。
 *
 * 本文件只读状态 + 封装输入回调所需的快照；按键仍须经 `guard.act()`。
 */
import { pollUntil } from "./poll.mjs";
import { tpToPoint } from "./start.mjs";
import { readCombatState, resolveWeaponDef, ammoIdOf } from "./combat.mjs";

export function activeGun(state) {
  if (!state?.ok || !Number.isInteger(state.active) || state.active < 0) return null;
  return state.weapons?.[state.active] ?? null;
}

export function magOf(state) {
  const n = activeGun(state)?.ammo;
  return Number.isFinite(n) ? Number(n) : null;
}

export function reserveOf(state, ammoId) {
  if (!state?.ok || !ammoId) return null;
  const n = state.bag?.[ammoId];
  return Number.isFinite(n) ? Number(n) : 0;
}

export function ammoTotal(state, ammoId) {
  const mag = magOf(state);
  const res = reserveOf(state, ammoId);
  if (mag == null || res == null) return null;
  return mag + res;
}

/** 页面侧权威补充：蹲姿、位移点、附近可交战目标（非玩家、存活、有 hp）。 */
export async function readG1Local(page) {
  return page.evaluate(() => {
    const g = window.__game ?? null;
    const loc = g?.loc ?? null;
    const pl = loc?.player ?? null;
    if (!pl) return { ok: false, reason: "no-player" };
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
    const others = (loc.chars ?? [])
      .filter((c) => c && c !== pl && c.alive !== false)
      .map((c) => ({
        id: c.id ?? null,
        name: c.name ?? null,
        kind: c.kind ?? null,
        botId: c.botId ?? null,
        faction: c.faction ?? null,
        hp: num(c.hp),
        maxHp: num(c.maxHp),
        x: num(c.x),
        z: num(c.z),
        y: num(c.y),
        lastHitT: num(c.lastHitT),
        dist: (Number.isFinite(c.x) && Number.isFinite(c.z) && Number.isFinite(pl.x) && Number.isFinite(pl.z))
          ? Math.hypot(c.x - pl.x, c.z - pl.z)
          : null,
      }))
      .sort((a, b) => (a.dist ?? 1e9) - (b.dist ?? 1e9));
    const zoneSafe = typeof loc.zoneAt === "function" ? Boolean(loc.zoneAt(pl.x, pl.z, "safe")) : null;
    // 只把可交战的 criminal/hostile/free 当作目标；居民/行人/店员的 faction 是 npc，不能当靶子。
    const combat = others.filter((c) => c.owner !== true && c.faction !== "npc" && c.faction !== "civilian" && c.faction !== "police" && (c.faction === "criminal" || c.faction === "hostile" || c.faction === "free") && (c.hp == null || c.hp > 0));
    return {
      ok: true,
      crouched: pl.crouched === true,
      moving: pl.moving === true,
      faction: pl.faction ?? null,
      x: num(pl.x),
      z: num(pl.z),
      y: num(pl.y),
      yaw: num(pl.yaw),
      zoneSafe,
      others,
      nearest: combat[0] ?? null,
    };
  }).catch((err) => ({ ok: false, reason: String(err?.message ?? err).slice(0, 160) }));
}

/** 读指定目标角色的战斗相关权威字段（命中判定含护甲，不只看 hp）。 */
export async function readG1TargetCombat(page, id) {
  return page.evaluate((tid) => {
    const l = window.__game?.loc;
    const p = l?.player;
    const c = (l?.chars ?? []).find((x) => x && x.id === tid);
    if (!p || !c) return null;
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
    return {
      id: c.id ?? tid,
      x: num(c.x), y: num(c.y), z: num(c.z),
      hp: num(c.hp), maxHp: num(c.maxHp), armor: num(c.armor) ?? 0,
      lastHitT: Number.isFinite(Number(c.lastHitT)) ? Number(c.lastHitT) : null,
      hitFxAt: Number.isFinite(Number(c.hitFx?.at)) ? Number(c.hitFx.at) : null,
      hitFxAmount: Number.isFinite(Number(c.hitFx?.amount)) ? Number(c.hitFx.amount) : null,
      hitFxArmor: c.hitFx?.armor === true,
      alive: c.alive !== false,
      dist: num(Math.hypot(c.x - p.x, c.z - p.z)),
    };
  }, id).catch(() => null);
}

/** 等目标出现命中反馈（hp 或护甲下降 / lastHitT / hitFx 推进），返回有效生命下降量。 */
export async function waitG1TargetDamaged(page, id, before, { timeoutMs = 2_500, pollMs = 100 } = {}) {
  if (!before) return { ok: false, reason: "no-before", damage: 0, before: null, after: null };
  const eff = (s) => (Number(s?.hp ?? 0) + Number(s?.armor ?? 0));
  const waited = await pollUntil(
    () => readG1TargetCombat(page, id),
    (s) => Boolean(s && (
      eff(s) < eff(before) - 0.01
      || (s.lastHitT !== null && (before.lastHitT === null || s.lastHitT > before.lastHitT))
      || (s.hitFxAt !== null && (before.hitFxAt === null || s.hitFxAt > before.hitFxAt))
    )),
    { label: `target-hit-${id}`, timeoutMs, pollMs },
  );
  const after = waited.value ?? waited.last ?? await readG1TargetCombat(page, id);
  return { ok: waited.ok, reason: waited.reason ?? null, damage: Math.max(0, eff(before) - eff(after)), before, after, hpDelta: Number(before.hp ?? 0) - Number(after?.hp ?? 0), armorDelta: Number(before.armor ?? 0) - Number(after?.armor ?? 0) };
}

/**
 * 开火前实时瞄准（输入前置 / setup，不产生断言值）：
 * 目标（hostile/camper）是带 AI 的活靶，会高速走位；预先按玩家坐标算一次 yaw/pitch 必然脱靶，
 * 而且 `Input.frame()` 先于 `view.update()` 执行，`it.aim` 取的是上一帧相机射线落点，写 yaw 后必须等渲染帧
 * 让相机射线真正扫到目标（`__view.aimTarget`）才能扣扳机。
 * 迭代必须在页面内按 rAF 逐帧闭环：按「相机实际位置 → 目标胸口」重解 yaw/pitch（pitch 正数朝下），
 * 等 1 个渲染帧后读 `__view.aimTarget`；命中目标 id 立即返回，避免 Node 往返延迟把活靶等走位。
 */
export async function aimG1AtTarget(page, targetId, { maxIter = 16, yOffset = 0.95, framesPerIter = 1 } = {}) {
  if (targetId === null || targetId === undefined) return { ok: false, reason: "no-target-id", iter: 0, rounds: [] };
  const res = await page.evaluate(async ({ id, maxIter, oy, frames }) => {
    const l = window.__game?.loc ?? null;
    const v = window.__view ?? null;
    const pl = l?.player ?? null;
    const rounds = [];
    if (!l || !pl || !v?.camera) return { ok: false, reason: "no-player-or-view", rounds };
    const waitFrames = (n) => new Promise((resolve) => {
      let left = Math.max(1, n | 0);
      const step = () => { left -= 1; if (left <= 0) resolve(); else requestAnimationFrame(step); };
      requestAnimationFrame(step);
    });
    for (let i = 0; i < maxIter; i += 1) {
      const c = (l?.chars ?? []).find((x) => x && x.id === id && x.alive !== false);
      if (!c) return { ok: false, reason: "target-gone", iter: i + 1, rounds };
      const cam = v.camera.position;
      const cy = Number.isFinite(Number(c.y)) ? Number(c.y) : Number(pl.y || 0);
      const tx = Number(c.x);
      const ty = cy + oy;
      const tz = Number(c.z);
      const dx = tx - cam.x;
      const dy = ty - cam.y;
      const dz = tz - cam.z;
      const len = Math.hypot(dx, dy, dz) || 1;
      const yaw = Math.atan2(dx, dz);
      // 产品视角 pitch 正数朝下：clientKernel.ts: aim.y = me.y + 1.45 - sin(pitch)*40
      const pitch = -Math.asin(Math.max(-1, Math.min(1, dy / len)));
      v.yaw = yaw;
      v.pitch = pitch;
      await waitFrames(frames);
      const aimId = v.aimTarget?.id ?? null;
      rounds.push({ iter: i + 1, yaw, pitch, aimTargetId: aimId });
      if (aimId === id) {
        return {
          ok: true, iter: i + 1, rounds,
          chk: {
            aimTargetId: aimId,
            yaw: Number.isFinite(Number(v.yaw)) ? Number(v.yaw) : null,
            pitch: Number.isFinite(Number(v.pitch)) ? Number(v.pitch) : null,
            aimPoint: v.aimPoint ? { x: Number(v.aimPoint.x), y: Number(v.aimPoint.y), z: Number(v.aimPoint.z) } : null,
          },
        };
      }
    }
    return { ok: false, reason: "aim-not-on-target", iter: maxIter, rounds };
  }, { id: targetId, maxIter, oy: yOffset, frames: framesPerIter }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), rounds: [] }));
  return res;
}

/**
 * 开火站位归一（setup，单次 TP）：GM 刷敌落点可能隔着建筑/进入安全区导致子弹命不中；
 * 用产品 grid.supportY/resolveCircle/clear 在目标周围预计算一个有清晰枪线、可站立、非安全区的位置，再单次 tpToPoint。
 */
export async function alignShotLane(page, targetId, { distance = 3.4, tolX = 1.0, tolZ = 1.0, tolY = 0.9 } = {}) {
  const plan = await page.evaluate(({ id, dist }) => {
    const g = window.__game?.link?.g ?? window.__game;
    const l = g?.loc;
    const p = l?.player;
    const gr = l?.grid;
    const c = (l?.chars ?? []).find((x) => x && x.id === id && x.alive !== false);
    if (!l || !p || !gr || !c) return { ok: false, reason: "no-target" };
    const waterY = Number.isFinite(Number(l?.def?.waterY)) ? Number(l.def.waterY) : -Infinity;
    const baseY = Number.isFinite(Number(c.y)) ? Number(c.y) : Number(p.y ?? 0.2);
    // 把玩家放到目标沿「当前视线反向」的距离点上：TP 后目标仍落在原 view.yaw 正前方，
    // 不需要重写 yaw/pitch（避免第三人称相机轨道/越肩偏移造成脱靶）。
    const viewYaw = Number.isFinite(window.__view?.yaw) ? window.__view.yaw : (Number.isFinite(p.yaw) ? p.yaw : 0);
    const baseA = viewYaw + Math.PI;
    const offsets = [0, 5, -5, 10, -10, 15, -15, 20, -20, 30, -30, 45, -45, 60, -60, 90, -90, 120, -120, 150, -150, 180];
    let best = null;
    for (const d of [dist, dist - 0.6, dist + 0.6, 2.4]) {
      for (const off of offsets) {
        const a = baseA + (off * Math.PI) / 180;
        const x = c.x + Math.sin(a) * d;
        const z = c.z + Math.cos(a) * d;
        let y = null;
        try { y = gr.supportY ? gr.supportY(x, z, 0.3, baseY, 1.0) : gr.groundAt?.(x, z); } catch { y = null; }
        if (!Number.isFinite(Number(y))) continue;
        y = Number(y);
        if (y <= waterY + 0.05) continue;
        if (typeof l.zoneAt === "function" && l.zoneAt(x, z, "safe")) continue;
        let blocked = false;
        try {
          blocked = Boolean(gr.resolveCircle?.({ x, z }, 0.35, y + 0.05, y + 1.6)) || Boolean(gr.circleBlocked?.(x, z, 0.35, y + 0.05));
        } catch { blocked = true; }
        if (blocked) continue;
        if (typeof gr.clear === "function" && !gr.clear(x, y + 1.4, z, c.x, baseY + 1.05, c.z)) continue;
        const score = Math.abs(off) + Math.abs(d - dist) * 2;
        if (!best || score < best.score) best = { x: +x.toFixed(2), y: +y.toFixed(2), z: +z.toFixed(2), d, offDeg: off, score: +score.toFixed(3) };
      }
      if (best) break;
    }
    return best ? { ok: true, point: best } : { ok: false, reason: "no-clear-lane" };
  }, { id: targetId, dist: distance }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!plan.ok) return plan;
  const moved = await tpToPoint(page, plan.point, { tolX, tolZ, tolY }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  return { ok: Boolean(moved?.ok), point: plan.point, moved, reason: moved?.ok ? null : (moved?.reason ?? "tp-failed") };
}

export async function waitCrouched(page, want, { timeoutMs = 3_000 } = {}) {
  return pollUntil(
    () => readG1Local(page),
    (s) => s?.ok === true && s.crouched === want,
    { label: want ? "crouch-on" : "crouch-off", timeoutMs, pollMs: 80 },
  );
}

export async function waitMag(page, mag, { timeoutMs = 8_000 } = {}) {
  return pollUntil(
    () => readCombatState(page),
    (s) => s?.ok === true && magOf(s) === mag,
    { label: `mag=${mag}`, timeoutMs, pollMs: 120 },
  );
}

export async function waitShotAdvanced(page, lastShotT, { timeoutMs = 4_000 } = {}) {
  return pollUntil(
    () => readCombatState(page),
    (s) => s?.ok === true && Number(s.player?.lastShotT) !== Number(lastShotT),
    { label: "lastShotT", timeoutMs, pollMs: 80 },
  );
}

export async function waitReloadSettled(page, { timeoutMs = 8_000 } = {}) {
  const saw = await pollUntil(
    () => readCombatState(page),
    (s) => s?.ok === true && (s.action?.kind === "reload" || (activeGun(s)?.reload ?? 0) > 0),
    { label: "reload-start", timeoutMs: Math.min(3_000, timeoutMs), pollMs: 80 },
  );
  const done = await pollUntil(
    () => readCombatState(page),
    (s) => s?.ok === true && s.action?.kind !== "reload" && !(activeGun(s)?.reload > 0),
    { label: "reload-done", timeoutMs, pollMs: 120 },
  );
  return { sawStart: saw.ok, settled: done.ok, last: done.last ?? saw.last };
}

export function describeShot(before, after, localBefore, localAfter) {
  const mag0 = magOf(before);
  const mag1 = magOf(after);
  const d = (localBefore?.ok && localAfter?.ok && Number.isFinite(localBefore.x) && Number.isFinite(localAfter.x))
    ? Math.hypot((localAfter.x - localBefore.x), (localAfter.z - localBefore.z))
    : null;
  const hp0 = localBefore?.nearest?.hp;
  const hp1 = localAfter?.nearest?.id === localBefore?.nearest?.id ? localAfter?.nearest?.hp : null;
  return {
    magBefore: mag0,
    magAfter: mag1,
    magDelta: mag0 != null && mag1 != null ? mag1 - mag0 : null,
    lastShotBefore: before?.player?.lastShotT ?? null,
    lastShotAfter: after?.player?.lastShotT ?? null,
    shot: Number(after?.player?.lastShotT) !== Number(before?.player?.lastShotT),
    distM: d,
    crouchedAfter: localAfter?.crouched ?? null,
    targetId: localBefore?.nearest?.id ?? null,
    targetHpBefore: hp0,
    targetHpAfter: hp1,
    targetHpDelta: hp0 != null && hp1 != null ? hp1 - hp0 : null,
    zoneSafe: localBefore?.zoneSafe ?? null,
  };
}

export { resolveWeaponDef, ammoIdOf };
