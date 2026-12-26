/**
 * b00-dev-b00-12：ROW-482（RN-1127-0144/0145/0146）minidrill 保险箱钻开三态助手（DEV-B00-12 独占）。
 *
 * 产品事实（D:\codes\redname）：
 *   - 可钻保险箱 `bp_safe_minidrill`（shared/dictionaries/loot-blueprints.json：interact.durationSec=60、requiredItem=minidrill、lock.mode=minidrill）。
 *   - 菜单 `core/systems/city/studioLootRules.ts:1689-1729`：有钻机 drill blocked=null；无钻机 blocked=missingToolMessage 且 missingTool=true；drilling 中 blocked=进行中剩余秒数。
 *   - 架设：`studioLootRules.ts:2113-2120` 先进入架设读条（约 2s，带 keep 距离校验），完成后消耗 1 台 minidrill 并置 drilling=true/drillEnd=now+60s；
 *     `tickStudioLootDrills` `:791-803` 到期置 unlocked=true/opened=true；完成后通用菜单出现搜索/打开选项。
 *   - GM 仅 setup/清理：`gmEnsureItemCount(page,"minidrill",1)` 补 1 台，pending_inbox 时 `gmGiveItemWithClaim` 自动签收并可能重进场景（身份回 civilian，需 ensureCriminal 复核）；
 *     清理统一 `gmCleanupItemToBaseline(page,"minidrill",baseline)`。
 */
import { pollUntil } from "./poll.mjs";
import { ensureCriminal } from "./mask.mjs";
import { readInvCount } from "./loot-state.mjs";
import { gmEnsureItemCount } from "./gm.mjs";
import { readStudioInterState, waitStudioActionEnd } from "./t1-safe-cargo.mjs";
import { prepareCityLootStand, pressInteractE, readLootMenu, waitForAction } from "./loot-interact.mjs";

/** 读/补 minidrill 到至少 1 台（GM setup）；pending 签收若重进场景则 ensureCriminal 复核。 */
export async function ensureMinidrillSupply(page, { timeoutMs = 100_000 } = {}) {
  const baseline = Number(await readInvCount(page, "minidrill")) || 0;
  const setup = await gmEnsureItemCount(page, "minidrill", 1, { timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e), before: baseline, after: baseline, granted: 0 }));
  if (!setup.ok) {
    return { ok: false, reason: setup.reason ?? "gm-supply-failed", baseline, setup, count: await readInvCount(page, "minidrill") };
  }
  let crim2 = null;
  if (setup.phase && setup.phase !== "already" && setup.phase !== "direct") {
    crim2 = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  }
  const count = Number(await readInvCount(page, "minidrill"));
  return {
    ok: count >= 1 && (!crim2 || crim2.ok === true),
    reason: count >= 1 ? (crim2 && !crim2.ok ? `identity-restore-after-claim:${crim2.reason ?? crim2.method ?? "failed"}` : null) : `count-not-met(${count})`,
    baseline, setup, crim2, count, granted: setup.granted ?? 0, phase: setup.phase ?? null,
  };
}

/** 取保险箱菜单中的 drill 选项摘要。 */
export function drillOptionOf(menu) {
  const opt = (menu?.options ?? []).find((o) => o.id === "drill") ?? null;
  return {
    exists: Boolean(opt),
    id: opt?.id ?? "drill",
    text: opt?.text ?? null,
    blocked: opt?.blocked ?? null,
    missingTool: opt?.missingTool === true,
    available: Boolean(opt && opt.blocked == null && opt.missingTool !== true),
    options: (menu?.options ?? []).map((o) => ({ id: o.id, text: o.text, blocked: o.blocked ?? null, missingTool: o.missingTool === true })),
  };
}

/** 站到可钻保险箱前并等菜单包含 drill 选项（requireAvailable=true 要求 blocked 为空）。 */
export async function prepareDrillSafeStand(page, target, { requireAvailable = true, distance = 1.2, timeoutMs = 6_000 } = {}) {
  const prep = await prepareCityLootStand(page, target, {
    distance, requireMenu: true, timeoutMs,
    menuPredicate: (m) => (m?.options ?? []).some((o) => o.id === "drill" && (!requireAvailable || o.blocked == null)),
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  const menu = prep.menu ?? (prep.ok ? null : await readLootMenu(page, target.id).catch(() => null));
  return { ok: prep.ok, reason: prep.ok ? null : (prep.reason ?? "menu-not-ready"), prep, menu: menu ?? null, drill: drillOptionOf(menu) };
}

/** 按 E 开始架设钻机并等待出现 drill 读条（action.kind=drill，进行中）。 */
export async function startDrillSetup(page, target, { testInfo = null, reason = "b00-12-drill", timeoutMs = 4_000 } = {}) {
  await pressInteractE(page, { reason, testInfo });
  const hit = await waitForAction(page, (action) => Boolean(action
    && action.kind === "drill"
    && Number(action.dur ?? 0) > 0
    && Number(action.t ?? 0) < Number(action.dur ?? 0)), { timeoutMs, pollMs: 50 });
  return { ok: hit.ok, state: hit.state ?? null, action: hit.state?.action ?? null, ms: hit.ms ?? null };
}

/** 等架设读条结束 → 轮询 drilling && minidrill 减少 1 → 等 unlocked/opened（≤95s）。 */
export async function finishDrillUntilOpened(page, target, { drillBefore, openTimeoutMs = 95_000 } = {}) {
  const end = await waitStudioActionEnd(page, { timeoutMs: 15_000 });
  const converge = await pollUntil(async () => {
    const st = await readStudioInterState(page, target.id);
    const count = Number(await readInvCount(page, "minidrill"));
    return { st, count };
  }, (s) => Boolean(s?.st?.drilling === true && Number(s.count) === Number(drillBefore) - 1), {
    timeoutMs: 6_000, pollMs: 200, label: "b00-12-drilling", log: false,
  });
  const drilling = converge.value ?? { st: await readStudioInterState(page, target.id), count: await readInvCount(page, "minidrill") };
  const openedHit = await pollUntil(() => readStudioInterState(page, target.id), (st) => Boolean(st?.unlocked && st?.opened), {
    timeoutMs: openTimeoutMs, pollMs: 1_000, label: "b00-12-safe-opened", log: false,
  });
  const openedState = openedHit.value ?? (await readStudioInterState(page, target.id));
  return {
    actionEnd: end,
    drillingState: drilling.st,
    drillCount: drilling.count,
    drillingOk: Boolean(converge.ok),
    openedOk: Boolean(openedHit.ok),
    openedState,
    openMs: openedHit.ms ?? null,
  };
}

/** 钻开后菜单是否有可用「搜索/打开」选项（可搜刮入口）。 */
export async function readSearchableSafeMenu(page, targetId) {
  const menu = await readLootMenu(page, targetId).catch(() => null);
  const opt = (menu?.options ?? []).find((o) => /搜索|打开/.test(String(o.text ?? "")) && o.blocked == null) ?? null;
  return {
    ok: Boolean(opt),
    option: opt ? { id: opt.id, text: opt.text, blocked: opt.blocked ?? null } : null,
    menu: { title: menu?.title ?? "", options: (menu?.options ?? []).map((o) => ({ id: o.id, text: o.text, blocked: o.blocked ?? null })) },
  };
}
