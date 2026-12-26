/**
 * b02-dev-b02-03（ROW-183）专属 flow：服务器大区控件探测 / 旧 UI 差异摘要 / 若控件存在则真实点击切换。
 *
 * 当前 realm 源码事实（D:/codes/redname @ e33eb722bb）：
 * - `net/realmClient.ts:1552-1558` 建角 `onlineOnboard` 以 `realmIdentity:true` 打开；
 * - `ui/panels/servers.ts:689,735` `regionOptions: args.realmIdentity ? null : regionChoices()`；
 * - `ui/panels/servers.ts:290-291` `regionField hidden: !options.regionOptions?.length`；
 * - `servers.ts:212-219` `regionChoices()`（EU / 美东）只在非 realmIdentity（旧 direct-online）路径可见。
 * 因此当前 realm 建角页无「服务器大区」单选控件，RN-1127-0008/0009 按总控 2026-12-18 口径 data-precondition(state) skip；
 * 若未来产品恢复该控件，本 flow 提供真实点击+回读断言路径。
 */
import { pollUntil } from "./poll.mjs";
import { readOnboardState } from "./b02-dev-b02-01.mjs";

/** 提取建角页服务器大区控件摘要（真实 DOM 是否可见/选项 aria-pressed 状态）。 */
export function regionControlSummary(state) {
  const groups = Array.isArray(state && state.groups) ? state.groups : [];
  let region = null;
  for (const g of groups) {
    if (/服务器大区/.test(String(g.label || ""))) { region = g; break; }
  }
  const choices = region && Array.isArray(region.choices) ? region.choices : [];
  const byId = (id) => choices.find((c) => c.id === id) ?? null;
  return {
    present: Boolean(region),
    visible: Boolean(state && state.regionGroupPresent),
    ids: choices.map((c) => c.id),
    eu: byId("eu"),
    use: byId("use"),
    sourceNote: "current product source: mountOnlineOnboard 固定 regionOptions: []（game/src/ui/panels/servers.ts:701,745）→ regionField hidden:!options.regionOptions?.length（game/src/ui-components/web/launch/profile-onboard-view/index.ts:261,388）；regionChoices() 仅用于州服列表 servers.ts:214-219,955，旧 CSV EU/美东单选已过期",
  };
}

/** 真实点击服务器大区选项并回读选中态（仅当控件存在时使用）。 */
export async function clickRegionAndVerify(page, targetId, otherId, { timeoutMs = 5_000 } = {}) {
  const before = await readOnboardState(page);
  const summary = regionControlSummary(before);
  if (!summary.visible || !summary.ids.includes(targetId) || !summary.ids.includes(otherId)) {
    return { ok: false, reason: "region-control-absent", before: summary };
  }
  try {
    const btn = page.locator(`#ui .panel[data-panel="onlineOnboard"] [role="group"][aria-label*="服务器大区"] [data-choice="${targetId}"]`).first();
    await btn.waitFor({ state: "visible", timeout: 3_000 });
    await btn.click({ timeout: 3_000 });
  } catch (err) {
    return { ok: false, reason: `click-failed:${String(err?.message ?? err).slice(0, 120)}`, before: summary };
  }
  const res = await pollUntil(() => readOnboardState(page), (s) => {
    const r = regionControlSummary(s);
    const target = targetId === "eu" ? r.eu : r.use;
    const other = otherId === "eu" ? r.eu : r.use;
    return Boolean(target && target.ariaPressed === "true" && target.selected === true
      && other && other.ariaPressed === "false" && other.selected === false);
  }, { timeoutMs, pollMs: 120, label: `b02-region-${targetId}` });
  const afterState = res.last ?? (await readOnboardState(page));
  const after = regionControlSummary(afterState);
  return { ok: res.ok, before: summary, after, ms: res.ms, reason: res.ok ? null : res.reason ?? "state-not-switched" };
}
