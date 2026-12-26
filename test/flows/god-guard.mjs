/**
 * god-guard：红名 / 刷敌 / 特区清场场景的统一「锁血前置 + finally 恢复」接口。
 *
 * 适用：脚本会进入 criminal 身份、GM 刷敌对目标或长时间停留在城市，且不校验玩家
 *       HP / 护甲 / 受击 / 倒地 / 死亡 / 重生时，在建立红名前开启无敌锁血并全程保持，
 *       避免特区清场事件或刷出的敌人把测试角色提前打倒（造成假失败/假 skip）。
 * 不适用：校验 HP 下降、护甲消耗、受击反馈、倒地、死亡、重生免疫的用例；这些用例必须
 *       保留真实伤害链路，不得套用锁血。
 *
 * 推荐用法：
 *   const guard = await beginGodGuard(page, { why: "ROW-xxx" });
 *   try { ... } finally { await restoreGodGuard(page, guard); }
 *   // 或 let guard = null; ... afterEach/finally 里 if (guard) await restoreGodGuard(page, guard)
 *
 * 契约：
 *   - 严格读取页面/玩家是否就绪：读不到不当作 false，不盲翻；
 *   - 记录 before 基线（true/false）；before=true 保持不动，before=false 才开启；
 *   - 优先 `heal.god` 显式布尔写入（服务端 room.ts:5587-5594 支持），失败回退 toggleGod；
 *   - 每次写入后轮询回读产品状态确认，不只信 GM 返回 ok；
 *   - restore 恢复到 before 基线（false→关，true→保持/恢复开），不污染账号；
 *   - 所有接口不抛异常，返回可写入 result/steps/annotation 的结构；默认 3 秒回读窗口可配置。
 */
import { pollUntil } from "./poll.mjs";
import { gmSim } from "./gm-extra.mjs";
import { gmToggleGod } from "./gm.mjs";

const clip = (v, n = 160) => String(v ?? "").slice(0, n);

/** 严格读取锁血状态：页面/玩家未就绪返回 { ok:false, reason }，不把未知当 false。 */
export async function readGodGuardState(page) {
  return page.evaluate(() => {
    const root = window.__game;
    const g = root?.link?.g ?? root;
    const ch = g?.loc?.player ?? root?.loc?.player ?? null;
    const p = g?.p ?? root?.p ?? null;
    if (!root) return { ok: false, reason: "game-not-ready", god: null };
    if (!ch || !p) return { ok: false, reason: "player-not-ready", god: null };
    const byState = p.godMode === true;
    const byChar = ch.godMode === true;
    return { ok: true, god: Boolean(byState || byChar), source: byState ? "player-state" : byChar ? "loc-player" : "off" };
  }).catch((e) => ({ ok: false, reason: clip(e?.message ?? e) || "eval-failed", god: null }));
}

async function waitGodState(page, want, { timeoutMs = 3_000, pollMs = 100 } = {}) {
  const waited = await pollUntil(
    () => readGodGuardState(page),
    (s) => s?.ok === true && s.god === want,
    { label: `god-${want ? "on" : "off"}`, timeoutMs, pollMs },
  );
  return {
    ok: waited.ok,
    state: waited.value ?? waited.last ?? null,
    reason: waited.reason ?? null,
    ms: waited.ms,
    samples: waited.samples,
  };
}

async function waitPlayerReady(page, { timeoutMs = 3_000, pollMs = 100 } = {}) {
  const waited = await pollUntil(
    () => readGodGuardState(page),
    (s) => s?.ok === true,
    { label: "god-guard-player", timeoutMs, pollMs },
  );
  return {
    ok: waited.ok,
    state: waited.value ?? waited.last ?? null,
    reason: waited.reason ?? null,
    ms: waited.ms,
  };
}

/**
 * 显式设置锁血状态：先写 heal.god boolean（幂等、不依赖翻转语义），失败才回退 toggleGod。
 * 只设置与目标不同的状态；设置后必须回读确认。
 */
export async function setGodGuardState(page, want, { timeoutMs = 3_000, pollMs = 100 } = {}) {
  const desired = Boolean(want);
  const current = await readGodGuardState(page);
  if (!current.ok) {
    return { ok: false, before: null, after: null, method: "none", reason: current.reason ?? "player-not-ready" };
  }
  const before = current.god;
  if (before === desired) {
    return { ok: true, before, after: before, method: "already", changed: false, reason: null };
  }

  // 1) 显式布尔写入（服务端 heal.god 支持 boolean，避免 toggle 误翻）
  const explicit = await gmSim(page, "heal", { god: desired }).catch((e) => ({ ok: false, error: clip(e?.message ?? e) }));
  // 端点明确拒绝时只做短回读确认即回退，避免空等完整超时；端点受理/未知时等完整回读窗口。
  const verifyMs = explicit?.ok === false ? Math.min(timeoutMs, 400) : timeoutMs;
  let verified = await waitGodState(page, desired, { timeoutMs: verifyMs, pollMs });
  if (verified.ok) {
    return {
      ok: true, before, after: verified.state?.god ?? desired, method: "heal.god",
      changed: true, endpointOk: explicit?.ok !== false, endpointError: explicit?.error ?? null, reason: null,
    };
  }

  // 2) 回退 toggle：仅当回读仍与目标不同才翻转，避免显式写入实际已生效时翻反
  const recheck = await readGodGuardState(page);
  if (recheck.ok && recheck.god === desired) {
    return {
      ok: true, before, after: recheck.god, method: "heal.god-verified",
      changed: true, endpointOk: explicit?.ok !== false, endpointError: explicit?.error ?? null, reason: null,
    };
  }
  if (!recheck.ok) {
    return {
      ok: false, before, after: null, method: "heal.god",
      changed: false, endpointOk: explicit?.ok !== false, endpointError: explicit?.error ?? null,
      reason: `recheck:${recheck.reason ?? "unavailable"}`,
    };
  }

  const toggle = await gmToggleGod(page).catch((e) => ({ ok: false, error: clip(e?.message ?? e) }));
  verified = await waitGodState(page, desired, { timeoutMs, pollMs });
  if (toggle?.ok !== false && verified.ok) {
    return {
      ok: true, before, after: verified.state?.god ?? desired, method: "toggleGod-fallback",
      changed: true, endpointOk: false, endpointError: explicit?.error ?? null, toggleError: null, reason: null,
    };
  }
  const errText = String(toggle?.error ?? explicit?.error ?? verified.reason ?? "");
  let diagnostics = null;
  let blocker = null;
  if (/permission|权限|没有这个操作/i.test(errText)) {
    diagnostics = await page.evaluate(async () => {
      try {
        const g = window.__game?.link?.g ?? window.__game;
        const gm = g?.backend?.gm;
        if (!gm?.capabilities) return { ok: false, reason: "no-capabilities" };
        const r = await gm.capabilities();
        const d = r?.data ?? r ?? {};
        const perms = Array.isArray(d.permissions) ? d.permissions : Object.keys(d.permissions || {});
        return { ok: r?.ok !== false, enabled: d.enabled !== false, scope: d.scope ?? null, permissions: perms.slice(0, 30), hasSceneSimApply: perms.includes("scene.sim.apply") };
      } catch (e) { return { ok: false, reason: String(e?.message ?? e).slice(0, 120) }; }
    }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
    if (diagnostics?.ok && (diagnostics.enabled === false || diagnostics.hasSceneSimApply === false)) blocker = "gm-rbac-permission";
    else blocker = "gm-endpoint-error";
  }
  return {
    ok: false, before, after: verified.state?.god ?? null, method: "toggleGod-fallback",
    changed: false, endpointOk: false, endpointError: explicit?.error ?? null,
    toggleError: toggle?.error ?? null, reason: toggle?.error ?? verified.reason ?? "god-set-not-confirmed",
    diagnostics, blocker,
  };
}

/**
 * 开始锁血守卫：读取基线并在需要时开启；返回的 guard 对象供 restoreGodGuard 在 finally 使用。
 * @returns {Promise<{ok:boolean, why?:string, before:boolean|null, after:boolean|null, toggled?:boolean, action?:string, reason?:string|null, set?:object}>}
 */
export async function beginGodGuard(page, { why = "god-guard", timeoutMs = 3_000, pollMs = 100 } = {}) {
  const ready = await waitPlayerReady(page, { timeoutMs, pollMs });
  if (!ready.ok) {
    return { ok: false, why, before: null, after: null, toggled: false, action: "not-ready", reason: ready.reason ?? "player-not-ready" };
  }
  const before = ready.state?.god === true;
  if (before) {
    return { ok: true, why, before: true, after: true, toggled: false, action: "already-on", reason: null };
  }
  const set = await setGodGuardState(page, true, { timeoutMs, pollMs });
  const guard = {
    ok: set.ok, why, before: false, after: set.after, toggled: set.ok && set.after === true,
    action: set.method, reason: set.reason ?? null, set,
  };
  console.log(new Date().toISOString(), "[god-guard]", JSON.stringify({ ev: "begin", ...guard }));
  return guard;
}

/**
 * finally / afterEach 恢复锁血基线：before=false 恢复为关，before=true 恢复为开；读不到时明确记录失败。
 */
export async function restoreGodGuard(page, guard, { timeoutMs = 3_000, pollMs = 100 } = {}) {
  if (!guard || guard.before === null || guard.before === undefined) {
    return { ok: true, skipped: true, before: guard?.before ?? null, target: null, after: null, action: "no-guard", reason: guard?.reason ?? null };
  }
  const target = guard.before === true;
  const set = await setGodGuardState(page, target, { timeoutMs, pollMs });
  const result = {
    ok: set.ok, why: guard.why ?? null, before: guard.before, target, after: set.after,
    currentBefore: set.before, toggled: set.changed === true || set.method === "toggleGod-fallback",
    action: set.method, method: set.method, reason: set.reason ?? null, set,
  };
  console.log(new Date().toISOString(), "[god-guard]", JSON.stringify({ ev: "restore", ...result }));
  return result;
}

/**
 * 一次性包裹：begin → fn(guard) → finally restore。适合短流程或需要异常安全的自定义前置。
 */
export async function withGodGuard(page, fn, opts = {}) {
  const guard = await beginGodGuard(page, opts);
  try {
    return await fn(guard);
  } finally {
    await restoreGodGuard(page, guard, opts);
  }
}

export const godGuardHelp = Object.freeze({
  module: "./god-guard.mjs",
  exports: ["readGodGuardState", "setGodGuardState", "beginGodGuard", "restoreGodGuard", "withGodGuard"],
});
