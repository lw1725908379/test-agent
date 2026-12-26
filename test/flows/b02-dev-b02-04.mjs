/**
 * b02-dev-b02-04（ROW-184）专属 flow：空代号点出发的拦截验证（输入清空 + 真实点击 + 负面观察窗）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb）：
 * - 空名校验：`core/data/nickname.ts:9-31`（min=3）；`ui/panels/servers.ts:252-257` checkCallsign 返回 null 并 setError；
 * - 提交拦截：`ui/panels/servers.ts:604-616` submitCreate 在 trimmed===null 时直接 return（不调用 onSubmit、不关面板、不导航）；
 * - 错误节点：`ui-components/web/launch/profile-onboard-view/index.ts:248-249,447`（代号字段内 `.rn-pc-profile-onboard-err[role=alert]`）；
 * - 无场景/加载：`net/realmClient.ts:1869-1884` 只有 onSubmit resolve 后才继续 intro prison 连接。
 */
import { pollUntil } from "./poll.mjs";
import { readLoadingScreen } from "./b01-dev-b01-01.mjs";
import {
  readFlowState, readOnboardState, clearCallsign, clickOnboardRun,
  installLoadingSampler, stopLoadingSampler,
} from "./b02-dev-b02-01.mjs";

/** 清空角色代号并确认为空，返回前/后状态。 */
export async function clearCallsignToEmpty(page) {
  const cleared = await clearCallsign(page);
  if (!cleared.ok) return { ok: false, reason: cleared.reason || "clear-failed", before: null, after: await readOnboardState(page) };
  const res = await pollUntil(() => readOnboardState(page), (s) => Boolean(s && s.callsignPresent && s.callsignValue === ""), {
    timeoutMs: 3_000, pollMs: 100, label: "b02-callsign-empty",
  });
  const after = res.last ?? (await readOnboardState(page));
  return { ok: res.ok && after.callsignValue === "", reason: res.ok ? null : "input-not-empty", after };
}

/** 空输入点出发：真实点击后观察 observeMs，期间轮询 loading 是否出现；返回前后建角页/流程状态与错误提示。 */
export async function submitEmptyAndObserve(page, { observeMs = 1_200, settlePollMs = 120 } = {}) {
  const before = await readOnboardState(page);
  const flowBefore = await readFlowState(page);
  const loadingBefore = await readLoadingScreen(page);
  await installLoadingSampler(page);
  const click = await clickOnboardRun(page);
  const started = Date.now();
  let loadingSeen = false;
  let loadingSample = null;
  let errorVisibleDuring = false;
  let errorTextDuring = "";
  while (Date.now() - started < observeMs) {
    const ls = await readLoadingScreen(page);
    if (ls && ls.visible) {
      loadingSeen = true;
      if (!loadingSample) loadingSample = ls;
    }
    const st = await readOnboardState(page);
    if (st.errorVisible && st.errorText) {
      errorVisibleDuring = true;
      errorTextDuring = st.errorText;
    }
    await page.waitForTimeout(settlePollMs).catch(() => undefined);
  }
  const after = await readOnboardState(page);
  const flowAfter = await readFlowState(page);
  const loadingAfter = await readLoadingScreen(page);
  const stopped = await stopLoadingSampler(page).catch(() => ({ samples: [] }));
  return {
    click,
    before,
    after,
    flowBefore,
    flowAfter,
    loadingBefore,
    loadingAfter,
    loadingSeen,
    loadingSample,
    loadingSamples: Array.isArray(stopped && stopped.samples) ? stopped.samples : [],
    errorVisibleDuring,
    errorTextDuring,
    observeMs,
    elapsedMs: Date.now() - started,
  };
}
