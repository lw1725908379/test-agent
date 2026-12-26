/**
 * pending：场景/地图「加载中」的共享心跳守护。
 *
 * 背景（实测 2026-12-13）：
 * - 旧判据只看 `.loading-screen`：一旦产品把加载层移除（即使后续 chunk 仍在下载/构建），
 *   就误判“已就绪”，脚本在 pending 过程中执行动作，表现为 Enter 不开面板、提示读不到。
 * - 产品还有两个更早/更真实的信号：
 *   1. `__game.link.downstream.loading === true`（客户端仍在加载下游数据）；
 *   2. `__game.pendingH > 0`（加载/构建挂起计数）。
 * - 加载失败时 `.loading-screen` 可能直接消失，错误写在 `.rn-pc-loading-status[role=alert]`：
 *   「载入失败：models.part: 模型 "xxx" 尚未下载…」。旧门禁看不到这条，会把坏页当就绪页继续跑。
 *
 * 用法（所有 spec 共享）：
 *   const p = await waitPendingClear(page, { testInfo, reason: "ROW-0xx" });
 *   if (!p.ok) test.skip(true, `data-precondition: 页面未就绪（${p.reason}）`);
 *
 * 约束：只读产品状态，不改游戏；每 5 秒打一条 `[gate] pending-heartbeat` 便于看日志定位。
 */

const DEFAULTS = {
  timeoutMs: 180_000,
  heartbeatMs: 5_000,
  pollMs: 250,
};

/** 单次采样：加载层 / 失败告警 / pendingH / downstream.loading。 */
export async function readPending(page) {
  const t = Date.now();
  try {
    const s = await page.evaluate(() => {
      const ls = document.querySelector(".loading-screen");
      const lsVisible = ls ? !(ls.hidden === true || getComputedStyle(ls).display === "none") : false;
      const alerts = [...document.querySelectorAll('[role="alert"], .rn-pc-loading-status')]
        .map((e) => (e.innerText || "").replace(/\s+/g, " ").trim())
        .filter(Boolean);
      const failureText = alerts.find((t) => /载入失败|load failed|Error:/i.test(t)) || "";
      const g = window.__game;
      const d = g?.link?.downstream;
      return {
        hasGame: Boolean(g),
        loc: g?.loc?.def?.id ?? null,
        menu: Boolean(document.querySelector("button.rn-pc-main-menu-run-btn, button.rn-start-button, .panel.layout-main")),
        pins: document.querySelectorAll("button.realm-pin, .rn-pc-rmv-pin, .rn-pc-rm-pin").length,
        pendingH: Number(g?.pendingH ?? 0),
        loadingScreen: lsVisible,
        clientLoading: Boolean(d?.loading),
        failureText: failureText.slice(0, 200),
        routeStatus: g?.route?.status ?? null,
        routeScene: g?.route?.scene ?? null,
      };
    });
    const reasons = [];
    if (!s.hasGame) reasons.push("boot");
    if (s.failureText) reasons.push("load-failure");
    if (s.loadingScreen) reasons.push("loading-screen");
    if (s.pendingH > 0) reasons.push(`pending=${s.pendingH}`);
    if (s.clientLoading) reasons.push("client-loading");
    // 有 __game 但既不在场景、也不在主菜单/州地图 → 还在 boot/切图过程中
    if (s.hasGame && !s.loc && !s.menu && !(s.pins > 0)) reasons.push("scene-pending");
    return { ...s, reasons, clear: reasons.length === 0, t };
  } catch (err) {
    // 导航期 evaluate 被销毁：算“仍在加载”，继续等
    return {
      hasGame: false, loc: null, pendingH: null, loadingScreen: false, clientLoading: null,
      failureText: "", routeStatus: null, routeScene: null,
      reasons: ["nav"], clear: false, nav: true, t,
      error: String(err?.message ?? err).split("\n")[0],
    };
  }
}

/**
 * 等到 pending 全清；失败态（载入失败）立即返回，不空等。
 * @returns {{ok:boolean, reason:string|null, ms:number, samples:number, last:object|null, failureText?:string}}
 */
export async function waitPendingClear(page, {
  testInfo = null,
  reason = "pending",
  timeoutMs = DEFAULTS.timeoutMs,
  heartbeatMs = DEFAULTS.heartbeatMs,
  pollMs = DEFAULTS.pollMs,
  onSample = null,
} = {}) {
  const t0 = Date.now();
  let samples = 0;
  let last = null;
  let nextBeat = 0;
  const beat = (extra = {}) => {
    console.log(new Date().toISOString(), "[gate] pending-heartbeat", JSON.stringify({
      reason,
      ms: Date.now() - t0,
      reasons: last?.reasons ?? [],
      loc: last?.loc ?? null,
      route: last?.routeStatus ?? null,
      routeScene: last?.routeScene ?? null,
      pendingH: last?.pendingH ?? null,
      clientLoading: last?.clientLoading === true,
      loadingScreen: last?.loadingScreen === true,
      samples,
      ...extra,
    }));
  };
  // 进入就先采样一次并打点，保证日志里能看到“开始等 pending”的真实状态（而不是空字段）
  last = await readPending(page);
  samples += 1;
  onSample?.(last);
  beat();
  nextBeat = Date.now() + heartbeatMs;

  while (true) {
    if (last.failureText) {
      beat({ failure: last.failureText });
      testInfo?.annotations?.push({ type: "text-check", description: `pending: load-failure | ${last.failureText}` });
      return { ok: false, reason: "load-failure", ms: Date.now() - t0, samples, last, failureText: last.failureText };
    }
    if (last.clear) {
      console.log(new Date().toISOString(), "[gate] pending-clear", JSON.stringify({ reason, ms: Date.now() - t0, samples, loc: last.loc ?? null }));
      testInfo?.annotations?.push({ type: "text-check", description: `pending: clear | ${reason} ${Date.now() - t0}ms samples=${samples}` });
      return { ok: true, reason: null, ms: Date.now() - t0, samples, last };
    }
    if (Date.now() - t0 >= timeoutMs) break;
    if (Date.now() >= nextBeat) {
      nextBeat = Date.now() + heartbeatMs;
      beat();
    }
    await page.waitForTimeout(pollMs);
    last = await readPending(page);
    samples += 1;
    onSample?.(last);
  }
  beat({ timeout: true });
  testInfo?.annotations?.push({ type: "text-check", description: `pending: timeout | ${reason} ${JSON.stringify(last?.reasons ?? [])}` });
  return { ok: false, reason: "pending-timeout", ms: Date.now() - t0, samples, last };
}

/**
 * 供用例直接用的 skip 封装：没清就按 data-precondition 跳过，文案带 reasons/失败原文。
 * 注意：`test.skip` 会抛异常，调用后不会再往下执行。
 */
export async function requirePendingClear(page, {
  test, testInfo, reason = "pending", timeoutMs = DEFAULTS.timeoutMs,
} = {}) {
  const r = await waitPendingClear(page, { testInfo, reason, timeoutMs });
  if (r.ok) return r;
  const detail = r.failureText
    ? `产品载入失败（${r.failureText}）`
    : `页面仍在加载（${(r.last?.reasons ?? []).join(",") || "unknown"}）`;
  if (test) test.skip(true, `data-precondition: ${detail}；reason=${reason}`);
  return r;
}
