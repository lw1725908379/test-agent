/**
 * 就绪探针：等待「加载完成 + 场景/州地图可用」，判据与产品源码对齐。
 *
 * 产品事实（bundle `game/assets/index-*.js`，2026-12-09 抓取核对）：
 * - 加载层 `div.loading-screen` 初始带 `hidden` 属性与 `data-state="loading"`；
 *   `setState(d)` 会写 `data-state`，`d === "failure"` 时 `role="alert"`（产品自己的加载失败信号）。
 * - 产品自带就绪门（`afterTick`）：`document.querySelector(".loading-screen")` 为 null 或 `hidden`，
 *   且 `__game.loc` 存在，且 `window.__view` 存在 → 才 postMessage `stPlaytest:ready`。
 * - 州地图态 `loc` 为 null、`__view` 未定义 → 必须单独判定（realm 模式），不能套用场景就绪门。
 * - `loc.replicaGeometryReady` 是渲染/LOD 剔除判据，**不是**场景就绪，不要用来等加载。
 *
 * 反 flaky 原则（成熟做法）：不用固定 sleep、不用 networkidle；DOM/状态探针 + 退避轮询 +
 * 「连续稳定 N 毫秒」+ 失败态立即返回（带原因），超时信息里带最后一次采样。
 */

/** 单次采样（导航期 evaluate 会被销毁 → 统一 catch 成 unknown，不抛给调用方）。 */
export async function readReadiness(page) {
  const t = Date.now();
  try {
    const s = await page.evaluate(() => {
      const el = document.querySelector('[data-rn-component="loading-screen"]') ?? document.querySelector(".loading-screen");
      const hidden = el ? (el.hidden === true || getComputedStyle(el).display === "none") : true;
      const state = el ? (el.dataset?.state ?? null) : null;
      const role = el ? (el.getAttribute("role") ?? null) : null;
      const g = window.__game;
      const loc = g?.loc ?? null;
      const pins = document.querySelectorAll('[data-rn-component="realm-map-view"] button, button.realm-pin').length;
      return {
        present: Boolean(el),
        hidden,
        state,
        role,
        failure: state === "failure",
        failureText: state === "failure" ? (el.innerText || "").replace(/\s+/g, " ").trim().slice(0, 200) : "",
        hasGame: Boolean(g),
        hasView: Boolean(window.__view),
        locId: loc?.def?.id ?? null,
        pins,
      };
    });
    const loadingDone = !s.present || s.hidden;
    const mode = s.failure
      ? "failure"
      : (!loadingDone ? "loading"
        : (s.pins > 0 && !s.locId ? "realm"
          : (s.hasGame && s.locId && s.hasView ? "scene" : "boot")));
    return { ...s, loadingDone, mode, nav: false, t };
  } catch (err) {
    // 导航期（Execution context was destroyed）→ 视为「还没到位」，继续轮询
    return {
      present: null, hidden: null, state: null, role: null, failure: false, failureText: "",
      hasGame: false, hasView: false, locId: null, pins: 0,
      loadingDone: false, mode: "unknown", nav: true, t,
      error: String(err?.message ?? err).split("\n")[0],
    };
  }
}

const DEFAULT_INTERVALS = [100, 200, 400, 800, 1_000, 1_500];

/**
 * 等到指定模式就绪并「连续稳定 stableMs」。
 * @param {"scene"|"realm"|"any"} expect  scene=产品就绪门（loc+__view+加载层结束）；realm=州地图（pins>0）；any=加载层结束
 * @returns {{ ok: boolean, ms: number, samples: number, reason: string|null, last: object }}
 */
export async function waitForReady(page, { expect = "scene", timeoutMs = 120_000, stableMs = 300, intervals = DEFAULT_INTERVALS, onSample = null } = {}) {
  const t0 = Date.now();
  let samples = 0;
  let last = null;
  let stableSince = null;
  let i = 0;
  while (Date.now() - t0 < timeoutMs) {
    const r = await readReadiness(page);
    samples += 1;
    last = r;
    if (onSample) onSample(r);
    if (r.failure) {
      return { ok: false, ms: Date.now() - t0, samples, reason: `load-failure(data-state=failure, role=${r.role}): ${r.failureText}`, last: r };
    }
    const matched = expect === "any" ? r.loadingDone
      : (expect === "realm" ? r.mode === "realm" : r.mode === "scene");
    if (matched) {
      if (stableSince === null) stableSince = Date.now();
      if (Date.now() - stableSince >= stableMs) {
        return { ok: true, ms: Date.now() - t0, samples, reason: null, last: r };
      }
    } else {
      stableSince = null;
    }
    const wait = intervals[Math.min(i, intervals.length - 1)];
    i += 1;
    await page.waitForTimeout(wait).catch(() => undefined);
  }
  return {
    ok: false,
    ms: Date.now() - t0,
    samples,
    reason: `timeout(expect=${expect}, last=${JSON.stringify({
      mode: last?.mode, state: last?.state, hidden: last?.hidden, present: last?.present,
      hasGame: last?.hasGame, hasView: last?.hasView, locId: last?.locId, pins: last?.pins,
      nav: last?.nav, error: last?.error ?? null,
    })})`,
    last,
  };
}

/** 读最近 toast（`travel.go` 等动作失败时产品用 toast 报错，不抛异常）。 */
export async function readToasts(page) {
  try {
    return await page.evaluate(() => {
      const box = document.querySelector('[data-rn-component="toast-stack"]') ?? document.querySelector(".hud-toasts");
      if (!box) return [];
      return [...box.children]
        .map((e) => ({ text: (e.innerText || e.textContent || "").replace(/\s+/g, " ").trim(), cls: String(e.className || "") }))
        .filter((x) => x.text)
        .slice(-6);
    });
  } catch {
    return [];
  }
}
