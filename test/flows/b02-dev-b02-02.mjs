/**
 * b02-dev-b02-02（ROW-182）专属 flow：主菜单刷新回主菜单校验 + 建角提交/加载页/监狱到达观察。
 *
 * 复用 b02-dev-b02-01 的隔离 context/读取/真实输入/一次性账号/页面侧加载采样器；
 * 加载页读取复用 b01-dev-b01-01#readLoadingScreen（同一 `[data-rn-component="loading-screen"]` 契约）。
 * 产品链：`ui/panels/servers.ts:605-640` submitCreate → `net/realmClient.ts:1519-1573` profile.alias + intake 转场
 * → `:1976-1989,2115-2143` intro prison 场景连接 → `main.ts:1557,1663-1675` 显示/隐藏 loading（prison→ship.webp）。
 */
import { pollUntil } from "./poll.mjs";
import { readLoadingScreen } from "./b01-dev-b01-01.mjs";
import {
  readMainMenuState, readFlowState, readOnboardState,
  clickOnboardRun, installLoadingSampler, stopLoadingSampler,
} from "./b02-dev-b02-01.mjs";

/** 在主菜单执行一次整页刷新（等价 F5；CDP 渲染进程不处理浏览器级 F5 快捷键），等主菜单重新就绪并做短观察窗。 */
export async function reloadAndWaitMainMenu(page, { timeoutMs = 60_000, settleMs = 800 } = {}) {
  const before = await readMainMenuState(page);
  let reloadError = null;
  try {
    await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
  } catch (err) {
    reloadError = String(err?.message ?? err).slice(0, 160);
  }
  const res = await pollUntil(() => readMainMenuState(page), (s) => Boolean(s && s.panelOpen && s.viewVisible), {
    timeoutMs, pollMs: 250, label: "b02-after-refresh",
  });
  // 负面观察窗：确认刷新后没有自动进入建角页/加载页（非就绪判据，仅稳定等待）
  if (res.ok) await page.waitForTimeout(settleMs).catch(() => undefined);
  const after = await readMainMenuState(page);
  const flow = await readFlowState(page);
  return {
    ok: res.ok && !reloadError,
    reloadError,
    before,
    after,
    flow,
    ms: res.ms,
    reason: reloadError || res.reason || null,
  };
}

/**
 * 点击建角页「出发」并观察加载页/进入目标场景。
 * - 加载页采样器先于点击安装（避免漏采短加载窗口）；
 * - 页面/产品报错（ACE 审核 10009/超时等）退避重试点击最多 maxErrorRetries 次；
 * - Node 侧 150ms 轮询，首次看到 loading 可见时回调 onLoadingSample（spec 截图）；
 * - requireLoc=true 时以 locId===expectedLoc 且 loading 隐藏为完成；false 时 loadingSeen 即满足（RN-1127-0005 只需加载页）。
 */
export async function submitOnboardAndObserve(page, {
  expectedLoc = "prison",
  timeoutMs = 120_000,
  requireLoc = true,
  onLoadingSample = null,
  maxErrorRetries = 4,
} = {}) {
  await installLoadingSampler(page);
  const started = Date.now();
  let attempts = 0;
  let click = await clickOnboardRun(page);
  attempts = 1;
  let loadingSeen = false;
  let loadingFirst = null;
  let loadingShotTaken = false;
  let lastState = null;
  let lastOnboard = null;
  let errorText = null;
  let completed = false;
  try {
    while (Date.now() - started < timeoutMs) {
      const onboard = await readOnboardState(page);
      lastOnboard = onboard;
      if (onboard.panelOpen && onboard.errorVisible) {
        const msg = String(onboard.errorText || "");
        const retryable = /内容安全审核暂时不可用|稍后重试|请求超时|连接超时|超时|审核暂时不可用|timeout/i.test(msg);
        if (retryable && attempts <= maxErrorRetries) {
          await page.waitForTimeout(Math.min(4_000, 1_200 * attempts)).catch(() => undefined);
          click = await clickOnboardRun(page);
          attempts += 1;
          continue;
        }
        errorText = msg;
        break;
      }
      const flow = await readFlowState(page);
      lastState = flow;
      if (!loadingSeen) {
        const ls = await readLoadingScreen(page);
        if (ls && ls.visible) {
          loadingSeen = true;
          loadingFirst = ls;
          if (typeof onLoadingSample === "function" && !loadingShotTaken) {
            loadingShotTaken = true;
            await onLoadingSample(ls).catch(() => undefined);
          }
        }
      }
      const locDone = flow.locId === expectedLoc && flow.loadingVisible === false;
      if (requireLoc ? locDone : loadingSeen) {
        if (requireLoc) await page.waitForTimeout(200).catch(() => undefined);
        lastState = await readFlowState(page);
        completed = true;
        break;
      }
      // 产品致命页（连接失败等，service-notice-modal）一旦出现即结束观察，不再空等完整超时。
      if (flow.fatalText && Date.now() - started > 3_000) break;
      await page.waitForTimeout(150).catch(() => undefined);
    }
  } finally {
    const stopped = await stopLoadingSampler(page).catch(() => ({ samples: [] }));
    const finalFlow = await readFlowState(page);
    const finalOnboard = await readOnboardState(page);
    const samples = Array.isArray(stopped && stopped.samples) ? stopped.samples : [];
    return {
      click,
      attempts,
      loadingSeen,
      loadingFirst,
      loadingSamples: samples,
      loadingShotTaken,
      reached: finalFlow.locId === expectedLoc && finalFlow.loadingVisible === false,
      completed,
      timeout: !completed && !errorText,
      errorText,
      fatalText: finalFlow.fatalText || null,
      lastState: lastState ?? finalFlow,
      finalFlow,
      finalOnboard,
      elapsedMs: Date.now() - started,
    };
  }
}
