/**
 * stand：场景门禁 + 站位解析（固化「不写死地图坐标」）。
 *
 * 背景（实测事故）：ROW-047 把 motel 的记录站位 (110.9, 281.8) 写死，跑测时场景已切到 prison（红名号），
 * 该坐标更新后在 prison 是海面 → TP 落水（swim=true / grounded=false）→ 只能 skip。
 * 根因不是 y 值、也不是 query 算法，而是「坐标与场景强绑定却没做场景校验」。
 *
 * 固化的三条规则：
 * 1. **场景门禁**：需要特定地图的用例，先 `ensureScene({locId|nameIncludes})`，不匹配 → skip data-precondition。
 * 2. **站位实时查询**：站位一律由 `resolveStand` 从产品数据（loc.inter + 交互半径）解析，不写死坐标。
 * 3. **落点强校验**：最终落点必须过 `tpToPoint`（车外 / 落地 / 非水域 / 非游泳），水里一律判失败。
 */
import { tpToPoint } from "./start.mjs";
import { findStand, faceTo as pkgFaceTo, readPrompt } from "../../packages/precise-interact/index.mjs";
import { readActionState } from "./input.mjs";

/** 场景门禁：当前 locId / 场景名不匹配 → skip data-precondition。 */
export async function ensureScene(page, { test, testInfo, locId = null, nameIncludes = null, reason = "scene" } = {}) {
  const s = await page.evaluate(() => {
    const d = window.__game?.loc?.def;
    return { locId: d?.id ?? null, locName: d?.name ?? null };
  }).catch(() => null);
  if (!s?.locId) test.skip(true, `data-precondition: 不在场景内（${reason}：locId=null，场景/地图未就绪）`);
  const okId = !locId || s.locId === locId;
  const okName = !nameIncludes || String(s.locName ?? "").includes(nameIncludes);
  if (!okId || !okName) {
    test.skip(true, `data-precondition: 当前不在目标场景（${reason}：locId=${s.locId} name=${s.locName}，需要 ${locId ?? nameIncludes}）`);
  }
  testInfo?.annotations?.push({ type: "text-check", description: `场景: ok | ${reason} locId=${s.locId} name=${s.locName}` });
  return s;
}

/** 从产品数据取交互物（按 id），返回 { id, label, x, z, radius, y }。 */
export async function readInteractable(page, id) {
  return page.evaluate((targetId) => {
    const l = window.__game?.loc;
    const arr = Array.isArray(l?.inter) ? l.inter : [];
    const it = arr.find((o) => o.id === targetId) ?? null;
    if (!it) return null;
    const gr = l?.grid;
    const gy = typeof gr?.groundAt === "function" ? gr.groundAt(it.x, it.z) : null;
    return {
      id: it.id ?? null,
      label: it.label ?? null,
      x: Number(it.x),
      z: Number(it.z),
      radius: Number.isFinite(Number(it.radius)) ? Number(it.radius) : 3.4,
      y: Number.isFinite(Number(gy)) ? Number(gy) : (Number.isFinite(Number(it.yOffset)) ? Number(it.yOffset) : 0.2),
    };
  }, id).catch(() => null);
}

/**
 * 站位解析：findStand 找候选（会 TP + 对齐朝向）→ tpToPoint 强校验落点 → 重新对齐朝向。
 * 返回 { ok, stand, tp, state, reason, trace }；失败 reason 形如 `findStand:...` / `tp:...`。
 */
export async function resolveStand(page, target, {
  dists = [1.2, 1.6, 2.2], maxDy = 1.6, degOffsets = [0, 15, -15, 30, -30, 45, -45, 180],
  tolX = 1, tolZ = 1, tolY = 1.2, strict = false, isFacingOk = null,
} = {}) {
  const started = Date.now();
  const findOpts = { dists, maxDy, strict };
  if (!strict) findOpts.degOffsets = degOffsets;
  const found = await findStand(page, target, findOpts);
  if (!found.ok) return { ok: false, reason: `findStand:${found.reason}`, trace: found.trace ?? null, ms: Date.now() - started };
  const landing = found.landing ?? null;
  const tp = landing?.ok
    ? { ok: true, reason: "single-tp-arrived", landing }
    : await tpToPoint(
      page,
      { x: found.stand.x, z: found.stand.z, y: found.stand.y ?? target.y ?? 0.2 },
      strict ? { tolX: 0.35, tolZ: 0.35, tolY: 0.6 } : { tolX, tolZ, tolY },
    );
  if (!tp.ok) return { ok: false, reason: `tp:${tp.reason}`, stand: found.stand, trace: found.trace ?? null, ms: Date.now() - started };
  // tpToPoint 不改朝向 → 必须重新正对；成功判据默认是「prompt 指向目标 label」，
  // 调用方可传 isFacingOk（如“菜单出现且归属目标”）替代 label 文本匹配。
  const face = await faceWithPrompt(page, target, { isFacingOk });
  if (!face.ok) {
    return { ok: false, reason: `face:${face.reason}`, stand: found.stand, tp, face, landing: found.landing ?? tp?.landing ?? null, trace: found.trace ?? null, ms: Date.now() - started };
  }
  const state = await readActionState(page);
  return { ok: true, stand: found.stand, tp, face, state, landing: found.landing ?? tp?.landing ?? null, ms: Date.now() - started };
}

/**
 * 读产品交互判据：interactionBlock(player, it, false, true)。
 * 返回 { valid, inReach, reason }：valid=false 表示判据失效（no-live-inter / eval-error / block-err），
 * 调用方应 **fail-fast**（oracle-invalid），不要把它当业务失败。
 */
export async function readInReach(page, id) {
  return page.evaluate((targetId) => {
    const l = window.__game?.loc;
    const pl = l?.player;
    const it = l?.getInter?.(targetId) ?? (Array.isArray(l?.inter) ? l.inter.find((o) => o.id === targetId) : null) ?? null;
    if (!l || !pl) return { valid: false, inReach: false, reason: "no-scene" };
    if (!it) return { valid: false, inReach: false, reason: "no-live-inter" };
    try {
      const reason = l.interactionBlock ? (l.interactionBlock(pl, it, false, true) ?? null) : "no-fn";
      if (reason === "no-fn") return { valid: false, inReach: false, reason: "no-fn" };
      return { valid: true, inReach: reason === null, reason: reason ?? null };
    } catch {
      return { valid: false, inReach: false, reason: "eval-error" };
    }
  }, id).catch(() => ({ valid: false, inReach: false, reason: "eval-err" }));
}

/**
 * 找一个「被遮挡」的站位（interactionBlock 非空），用于负向断言「遮挡时不出现提示」。
 * 先在产品状态里用虚拟玩家坐标遍历候选并调用 interactionBlock（含网格/水体预检，不 TP），
 * 命中后只做单次 tpToPoint；找不到返回 null（调用方按 info 处理，不要判失败）。
 */
export async function findBlockedSpot(page, target, { distances = null, angleStep = 30, maxTries = 24 } = {}) {
  const r = Number.isFinite(target.radius) ? target.radius : 3.4;
  const ds = distances ?? [r - 0.4, r - 0.9, 1.0];
  const found = await page.evaluate(({ tx, tz, r2, ds2, step, id, yv, maxTries: max }) => {
    const l = window.__game?.loc;
    const pl = l?.player;
    if (!l || !pl) return null;
    const waterY = Number.isFinite(Number(l.def?.waterY)) ? Number(l.def.waterY) : -Infinity;
    const it = l.getInter?.(id) ?? { id, x: tx, z: tz, r: r2 };
    let tries = 0;
    for (const d of ds2) {
      for (let a = 0; a < 360; a += step) {
        if (tries >= max) return null;
        const x = tx + Math.sin((a * Math.PI) / 180) * d;
        const z = tz + Math.cos((a * Math.PI) / 180) * d;
        tries += 1;
        let gy = null;
        try {
          gy = typeof l.grid?.supportY === "function" ? l.grid.supportY(x, z, 0.28, yv, 0.35) : l.grid?.groundAt?.(x, z);
        } catch { gy = null; }
        if (!Number.isFinite(Number(gy))) continue;
        gy = Number(gy);
        if (gy <= waterY + 0.05) continue;
        if (l.grid?.circleBlocked?.(x, z, 0.35, gy)) continue;
        const fake = { ...pl, x, z, y: gy };
        let reason = null;
        try {
          reason = l.interactionBlock ? (l.interactionBlock(fake, it, false, true) ?? null) : null;
        } catch { reason = "eval-error"; }
        if (reason && reason !== "no-fn" && reason !== "eval-error" && reason !== "block-err") {
          return { x: +x.toFixed(2), z: +z.toFixed(2), y: +gy.toFixed(2), d: +d.toFixed(2), angle: a, reason };
        }
      }
    }
    return null;
  }, { tx: target.x, tz: target.z, r2: r, ds2: ds, step: angleStep, id: target.id, yv: target.y ?? 0.2, maxTries }).catch(() => null);
  if (!found) return null;
  const tp = await tpToPoint(page, found, { tolX: 0.35, tolZ: 0.35, tolY: 0.6 });
  if (!tp.ok) return null;
  return { x: found.x, z: found.z, y: found.y, d: found.d, angle: found.angle, reason: found.reason, tp };
}

/**
 * 正对目标并**读回校验**（闭环，替代「写完就不管」）。
 *
 * 实测（roam 店员，2026-12）：prompt 识别**只看 `view.yaw`** ——
 *   只写 player.yaw → 不出 prompt；只写 view.yaw → 出 prompt；eyeYaw / pitch 无关。
 * 因此：写 `view.yaw`（player.yaw 跟随）→ 读回 `view.yaw` 与「玩家→目标」方位角的误差 → 超差重试。
 * 返回 { ok, want, viewYaw, playerYaw, error, rounds, reason }。
 */
export async function faceTarget(page, target, { away = false, tolerance = 0.05, maxRounds = 4, settleMs = 300 } = {}) {
  let last = null;
  for (let i = 0; i < maxRounds; i += 1) {
    const applied = await page.evaluate(({ x, z, back }) => {
      const pl = window.__game?.loc?.player;
      if (!pl) return null;
      let want = Math.atan2(x - pl.x, z - pl.z);
      if (back) want += Math.PI;
      if (window.__view && "yaw" in window.__view) window.__view.yaw = want; // 关键字段
      pl.yaw = want;
      return { want };
    }, { x: target.x, z: target.z, back: away }).catch(() => null);
    if (!applied) return { ok: false, reason: "no-player", rounds: i + 1 };
    await page.waitForTimeout(settleMs);
    const now = await page.evaluate(({ x, z, back }) => {
      const pl = window.__game?.loc?.player;
      const v = window.__view;
      if (!pl) return null;
      let want = Math.atan2(x - pl.x, z - pl.z);
      if (back) want += Math.PI;
      const viewYaw = Number.isFinite(v?.yaw) ? v.yaw : null;
      let err = viewYaw === null ? null : want - viewYaw;
      if (err !== null) err = Math.atan2(Math.sin(err), Math.cos(err));
      return { want, viewYaw, playerYaw: Number.isFinite(pl.yaw) ? pl.yaw : null, error: err };
    }, { x: target.x, z: target.z, back: away }).catch(() => null);
    if (!now || now.viewYaw === null || now.error === null) return { ok: false, reason: "no-view-yaw", rounds: i + 1 };
    last = {
      want: +now.want.toFixed(3),
      viewYaw: +now.viewYaw.toFixed(3),
      playerYaw: now.playerYaw === null ? null : +now.playerYaw.toFixed(3),
      error: +now.error.toFixed(3),
      rounds: i + 1,
    };
    if (Math.abs(now.error) <= tolerance) return { ok: true, ...last };
  }
  return { ok: false, reason: `yaw-error(${last?.error})`, ...(last ?? {}) };
}

/** 兼容旧调用：faceTo(page, x, z, { away }) → 走 faceTarget（带读回校验）。 */
export async function faceTo(page, x, z, opts = {}) {
  return faceTarget(page, { x, z }, opts);
}

/** 正则转义（label 可能含特殊字符）。 */
function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 轮询 prompt 直到匹配（避免「刚转过去还没刷新」的假失败）。 */
export async function pollPrompt(page, match, { timeoutMs = 4_000, pollMs = 250 } = {}) {
  const t0 = Date.now();
  let prompt = "";
  while (Date.now() - t0 < timeoutMs) {
    prompt = await readPrompt(page);
    if (prompt && match.test(prompt)) return { ok: true, prompt, ms: Date.now() - t0 };
    await page.waitForTimeout(pollMs);
  }
  return { ok: false, prompt, ms: Date.now() - t0 };
}

/**
 * 正对目标，**以「prompt 指向目标 label」为唯一成功判据**（成熟做法：qualify = 站位 + 面向 + 出 prompt）。
 *
 * 顺序：
 *  1. 包内 `faceTo` 鼠标闭环（README 经验：游戏每帧用相机重置朝向，必须用鼠标改相机）；
 *  2. 兜底：写 `view.yaw`（+player.yaw）+ 读回校验 + 轮询 prompt（无指针锁 / 鼠标无效时）。
 * 两条路径都用 **目标 label** 匹配 prompt，避免把「别的交互物」的提示当成功（实测：站在储物柜旁时最近交互物 ≠ 所指对象）。
 * 返回 { ok, method, prompt, attempts[] }；attempts 逐条留证据。
 */
export async function faceWithPrompt(page, target, { steps = 10, timeoutMs = 4_000, isFacingOk = null } = {}) {
  const label = target.label ?? "";
  const match = label ? new RegExp(escapeRegExp(label)) : /E/;
  const attempts = [];
  const customOk = async () => {
    if (typeof isFacingOk !== "function") return false;
    try { return Boolean(await isFacingOk()); } catch { return false; }
  };

  const mouse = await pkgFaceTo(page, target, { steps, match }).catch(() => ({ ok: false, prompt: "", steps: 0 }));
  attempts.push({ method: "mouse-loop", ok: Boolean(mouse.ok), prompt: mouse.prompt ?? "", steps: mouse.steps ?? 0 });
  if (mouse.ok) return { ok: true, method: "mouse-loop", prompt: mouse.prompt, attempts };
  if (await customOk()) return { ok: true, method: "custom", prompt: mouse.prompt ?? "", attempts };

  const yaw = await faceTarget(page, target);
  const polled = await pollPrompt(page, match, { timeoutMs });
  attempts.push({ method: "yaw-write", ok: polled.ok, prompt: polled.prompt, yaw });
  if (polled.ok) return { ok: true, method: "yaw-write", prompt: polled.prompt, yaw, attempts };
  if (await customOk()) return { ok: true, method: "custom", prompt: polled.prompt, yaw, attempts };

  // 失败也给明确原因：调用方据此区分“没有提示”和“提示未指向目标”
  const reason = label ? `no-prompt(label=${label})` : "no-prompt";
  return { ok: false, method: "none", reason, prompt: polled.prompt, yaw, attempts };
}
