/**
 * guard：统一输入守护（加载期不执行、残留按键清理、pending 分级、度量聚合）。
 *
 * 设计要点（结合成熟做法与本项目实测）：
 * 1. **唯一入口**：`act()` / `guardPrecheck()` 是发输入前的强制门禁 —— 地图加载完成（非 pending）、
 *    无残留按键、无遮挡、输入可用；spec/flow 不再直接裸调 page.keyboard / page.mouse。
 * 2. **route.view pending 心跳**：有效服务端状态持续返回时续租 Playwright timeout；不设置固定总等待时限。
 *    route.view 心跳失联才按 lease 结束；同一 run 多次失联升级为 [env] 失败。
 * 3. **残留按键**：加载期产品可能缓冲按键并在加载后一次性生效 → 门禁通过前主动松开全部游戏键。
 * 4. **度量**：每次门禁记录 {map.ms/reasons/stableFor, occlusion.ms/rounds, alive.ms/moved, totalMs}，
 *    供报告聚合；等待日志同时记录 route.view 状态、游戏运行态和 progress 停滞时长。
 */
import { waitMapLoaded } from "./start.mjs";
import { clearOcclusion, probeInputAlive } from "./input.mjs";
import { waitPendingClear } from "./pending.mjs";

export const GUARD_DEFAULTS = Object.freeze({
  pendingWarnMs: 8_000,   // 超过此等待时长记 annotation
  occlusionRounds: 8,     // 清遮挡最多轮数（每轮 450ms）
  aliveKey: "w",
  aliveMs: 200,
  maxPendingPerRun: 2,    // 同一 run 允许的 pending 次数，超过升级为 [env]
});

/** 可能在加载期被缓冲的游戏键：门禁前统一松开。 */
const GAME_KEYS = [
  "w", "a", "s", "d", "e", "f", "c", ",", "1", "2", "3", "4", "5", "6",
  "Tab", "Space", "Shift", "ShiftLeft", "ShiftRight",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Control", "Alt",
];

const stats = { pending: 0, gates: [] };

/** 有 test 就 skip（spec 级调用），没有就抛明确 env 错误（act() 内部调用，避免 undefined.skip）。 */
function skipOrThrow(test, message) {
  if (typeof test?.skip === "function") { test.skip(true, message); return; }
  throw new Error("[env] " + message);
}

export function resetGuardStats() {
  stats.pending = 0;
  stats.gates.length = 0;
}

export function getGuardStats() {
  const totalMs = stats.gates.reduce((sum, g) => sum + (g.totalMs ?? 0), 0);
  return { pending: stats.pending, gates: [...stats.gates], totalMs };
}

/** 松开所有游戏键（防加载期缓冲的键在加载后生效）。 */
export async function releaseAllKeys(page) {
  for (const key of GAME_KEYS) {
    await page.keyboard.up(key).catch(() => undefined);
  }
  await page.mouse.up().catch(() => undefined);
  return { released: GAME_KEYS.length };
}

/**
 * 地图门禁（非 pending）+ 松开残留按键。
 * 可单独使用（例如「先 TP 到开阔点、再做输入门禁」的两段式：action-prep）。
 */
export async function guardMapGate(page, {
  test, testInfo, reason = "guard",
  warnMs = GUARD_DEFAULTS.pendingWarnMs,
} = {}) {
  const started = Date.now();
  const map = await waitMapLoaded(page, {
    testInfo,
    onSample: (s) => {
      if (s.progressChanged) console.log("[gate] scene-progress", JSON.stringify({ reason, ms: s.elapsedMs, loc: s.locId, route: s.route?.status ?? null, routeScene: s.route?.scene ?? null, player: s.playerReady, grid: s.gridReady, pos: s.pos }));
    },
    onHeartbeat: (s) => {
      console.log("[gate] route-heartbeat", JSON.stringify({
        reason, ms: s.elapsedMs, route: { status: s.route?.status ?? null, scene: s.route?.scene ?? null, next: s.route?.next?.scene ?? null, reason: s.route?.reason ?? null },
        loc: s.locId, realm: s.realm, epoch: s.epoch, server: s.hasServer, downstream: s.downstream, loading: s.clientLoading,
        player: s.playerReady, grid: s.gridReady, leaseMs: s.leaseMs, timeoutRenewed: s.leaseRenewed,
        testTimeoutMs: s.timeoutMs, progressStalledMs: s.progressStalledMs, heartbeatCount: s.heartbeats,
      }));
    },
  });
  const gate = {
    reason,
    map: { ready: map.ready, ms: map.ms ?? null, reasons: map.reasons ?? [], stableFor: map.stableFor ?? null },
  };
  if (!map.ready) {
    stats.pending += 1;
    console.log("[gate] map-pending", JSON.stringify({
      reason,
      url: page.url().split(/[?#]/, 1)[0],
      ms: map.ms ?? null,
      reasons: map.reasons ?? [],
      heartbeats: map.heartbeats ?? 0,
      routeCalls: map.routeCalls ?? 0,
      sample: map.sample ?? null,
    }));
    if (testInfo) {
      const shot = testInfo.outputPath("gate-map-pending.png");
      const shotOk = await page.screenshot({ path: shot }).then(() => true, () => false);
      if (shotOk) await testInfo.attach("gate-map-pending", { path: shot, contentType: "image/png" }).catch(() => null);
    }
    if (stats.pending > GUARD_DEFAULTS.maxPendingPerRun) {
      throw new Error(`[env] 地图持续 pending（本次 run 第 ${stats.pending} 次；reason=${reason}；reasons=${(map.reasons ?? []).join(",")}；ms=${map.ms}）`);
    }
    const s = map.sample ?? {};
    skipOrThrow(test, `data-precondition: 产品场景状态未就绪（${reason}；route=${s.route?.status ?? "无响应"}/${s.route?.scene ?? "-"} loc=${s.locId ?? "-"} server=${s.hasServer ? "ok" : "none"} downstream=${s.downstream ? "ok" : "none"} player=${s.playerReady ? "ok" : "none"} grid=${s.gridReady ? "ok" : "none"}；reasons=${(map.reasons ?? []).join(",")} API心跳=${map.heartbeats ?? 0} routeCalls=${map.routeCalls ?? 0} ms=${map.ms}）`);
  }
  if ((map.ms ?? 0) > warnMs) {
    console.log("[gate] map-slow", JSON.stringify({ reason, ms: map.ms, reasons: map.reasons ?? [] }));
    testInfo?.annotations?.push({
      type: "text-check",
      description: `pending-wait: miss | ${reason} reasons=${(map.reasons ?? []).join(",")} ms=${map.ms}`,
    });
  }
  // 共享 pending 守护（所有 spec 经 act/guardPrecheck 自动生效）：
  // 加载层消失 ≠ 加载完成——downstream.loading / pendingH 仍可能为真；
  // 载入失败（.rn-pc-loading-status）要立即停，避免在坏页上执行动作后误判成用例失败。
  const pend = await waitPendingClear(page, { testInfo, reason });
  gate.pending = { ok: pend.ok, ms: pend.ms ?? null, reasons: pend.last?.reasons ?? [], samples: pend.samples ?? null };
  if (!pend.ok) {
    const detail = pend.failureText
      ? `产品载入失败（${pend.failureText}）`
      : `页面仍在加载（${(pend.last?.reasons ?? []).join(",") || "unknown"}，${pend.ms}ms）`;
    skipOrThrow(test, `data-precondition: ${detail}（${reason}）`);
  }
  gate.keys = await releaseAllKeys(page);
  gate.mapMs = Date.now() - started;
  stats.gates.push(gate);
  return gate;
}

/**
 * 输入门禁：清遮挡 + 输入活性。
 * 放在 TP 之后调用可避免「起点就在 NPC 旁 → 世界菜单自动弹出 → 门禁误判遮挡」。
 */
export async function guardInputGate(page, {
  test, testInfo, reason = "guard",
  occlusionRounds = GUARD_DEFAULTS.occlusionRounds,
  aliveKey = GUARD_DEFAULTS.aliveKey,
  aliveMs = GUARD_DEFAULTS.aliveMs,
  allowPromptMenu = false,
  keepPanels = false,
  // false = 不做 W 活性探测（滚轮/菜单类动作不依赖移动，角色贴墙时会把 0.04m 误判成输入失效）
  aliveProbe = true,
} = {}) {
  const started = Date.now();
  const occ = await clearOcclusion(page, { maxRounds: occlusionRounds, allowPromptMenu, keepPanels });
  const gate = {
    reason,
    occlusion: { ok: occ.ok, rounds: occ.rounds, ms: occ.ms ?? null, promptMenu: occ.promptMenu === true, reason: occ.reason ?? null },
  };
  if (!occ.ok) {
    skipOrThrow(test, `data-precondition: 遮挡未清（environment：${reason}，reason=${occ.reason ?? "unknown"}，last=${JSON.stringify(occ.last)}）`);
  }
  // 世界菜单打开时按键会被菜单吞掉 → 不做 W 活性探测（只读/TP 型用例不依赖 W）
  const alive = !aliveProbe
    ? { ok: true, moved: null, ms: 0, skipped: "alive-probe-off" }
    : occ.promptMenu
      ? { ok: true, moved: null, ms: 0, skipped: "prompt-menu" }
      : await probeInputAlive(page, { key: aliveKey, ms: aliveMs });
  gate.alive = { ok: alive.ok, moved: alive.moved, ms: alive.ms ?? null, skipped: alive.skipped ?? null };
  if (!alive.ok) {
    skipOrThrow(test, `data-precondition: 输入未激活（environment：${reason}，${aliveKey} ${aliveMs}ms 位移=${alive.moved}）`);
  }
  gate.inputMs = Date.now() - started;
  stats.gates.push(gate);
  return gate;
}

/** 输入前门禁（地图 + 输入一次做完）；需要「先 TP 再门禁」时用 guardMapGate + guardInputGate。 */
export async function guardPrecheck(page, opts = {}) {
  const mapGate = await guardMapGate(page, opts);
  const inputGate = await guardInputGate(page, opts);
  return { ...mapGate, ...inputGate, totalMs: (mapGate.mapMs ?? 0) + (inputGate.inputMs ?? 0) };
}

/** 唯一输入出口：门禁通过后执行 fn，返回 { out, guard }。 */
export async function act(page, fn, opts = {}) {
  // 调用方未显式传入时使用当前 Playwright 上下文，确保 pending 心跳能够续租。
  let testInfo = opts.testInfo;
  if (!testInfo) {
    try { testInfo = (await import("@playwright/test")).test.info(); } catch { testInfo = null; }
  }
  const guard = await guardPrecheck(page, { ...opts, testInfo });
  const out = await fn();
  return { out, guard };
}
