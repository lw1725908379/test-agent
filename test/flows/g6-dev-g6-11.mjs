/**
 * g6-dev-g6-11（ROW-351）专属 flow：四案缺工具阻挡探测、钻机消耗后离开返回再观察、玻璃刀仅 1 把使用；
 * 再导出 g6-dev-g6-07 通用劫案能力。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 四案 `city_heist`：heist_bank(requiredTool=drill,label 银行金库)、heist_armory(requiredTool=idcard_armory,label 大都会海湾警署军械库)、
 *   heist_egg(requiredTool=glasscutter,label BIG EGG #53)、heist_buletti(requiredTool=jammer,label BULETTI)；
 *   `heists.ts:242-262 criminalOptions` 缺对应道具 → option id=place blocked=itemRequired(name) 且 missingTool=true；按 E 不进入读条、阶段不推进；
 * - 银行钻机：`place()` 消耗 1 drill → phase=attempt left=120；`tickHeists:740-770` 无人值守递减；离开案点不取消（`observeLeaveAndReturn` 记录 continues/completed/reset）；
 *   phase=attempt 时菜单 option id=wait blocked「进行中，剩余 N 秒」（无可用 place），外库门/阶段保持；若中途被巡警/区域清缴重置则回 idle/left=0；
 * - 美术馆彩蛋：仅持 1 把 glasscutter 时 `place()` 消耗 1 把（takeItem）→ inv glasscutter 1→0、egg phase=attempt、left=25；
 *   奖励 `imperial_gold_crown` 仅在 phase=ready 的 take 读条完成后入包（本行只验证作业可开始与工具数量归零，不提前发奖）。
 *
 * 菜单只读 oracle 与站位复用 `g6-dev-g6-07.mjs`（prepareBankSite/analyzeVaultMenu/attemptBankDrill/observeLeaveAndReturn/attemptHeistPlace）。
 */
import { readMaskState } from "./mask.mjs";
import { pressInteractE } from "./loot-interact.mjs";
import {
  readVaultState, isHeistFreshIdle, isVaultFreshIdle, readVaultMenu, prepareBankSite, analyzeVaultMenu,
  attemptHeistPlace, attemptBankDrill, observeLeaveAndReturn, waitHeistPhase, claimHeistReward, ensureItemCountExact,
  BANK_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE, GOLD_SITE,
} from "./g6-dev-g6-07.mjs";

export {
  readVaultState, isHeistFreshIdle, isVaultFreshIdle, readVaultMenu, prepareBankSite, analyzeVaultMenu,
  attemptHeistPlace, attemptBankDrill, observeLeaveAndReturn, waitHeistPhase, claimHeistReward, ensureItemCountExact,
  BANK_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE, GOLD_SITE,
};

/**
 * 0424 单目标：红名未持有该案所需工具/卡时，站到案点读取菜单（place 项 blocked/missingTool）并真实按 E 记录实际交互、
 * 提示与阶段/库存是否推进。不消耗道具。
 */
export async function probeMissingToolSite(page, { siteId, testInfo = null, reason = "ROW-351-0424", hooks = null } = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const stateBefore = await readVaultState(page);
  const prep = await prepareBankSite(page, siteId, {
    menuPredicate: (m) => (m?.options ?? []).some((o) => o.id === "place"),
    distance: 1.2, timeoutMs: 8_000,
  }).catch((e) => ({ ok: false, stage: "input", reason: String(e?.message ?? e).slice(0, 140) }));
  if (!prep.ok) {
    return { ok: false, stage: prep.stage === "target" ? "state" : "input", reason: prep.reason ?? "site-stand-failed", siteId, stateBefore, prep };
  }
  const menuModel = { ok: true, title: prep.menu?.title ?? "", options: prep.menu?.options ?? [] };
  const analysis = analyzeVaultMenu(menuModel);
  await callHook("onReady", { siteId, prep, analysis, stateBefore });
  const before = await readVaultState(page);
  const toastsBefore = before?.toasts ?? [];
  let pressError = null;
  try { await pressInteractE(page, { reason: `${reason}-${siteId}`, testInfo }); } catch (e) { pressError = String(e?.message ?? e).slice(0, 140); }
  await page.waitForTimeout(800).catch(() => undefined);
  const after = await readVaultState(page);
  const maskAfter = await readMaskState(page).catch(() => null);
  await callHook("onAfter", { siteId, after, maskAfter, pressError });
  const key = siteId === BANK_SITE ? "bank" : siteId === ARMORY_SITE ? "armory" : siteId === EGG_SITE ? "egg" : siteId === BULETTI_SITE ? "buletti" : "gold";
  return {
    ok: Boolean(analysis.place && analysis.place.blocked && analysis.place.missingTool === true),
    stage: analysis.placeBlocked ? (analysis.place?.missingTool ? "missing-tool" : "blocked-other") : "unexpected",
    reason: pressError ?? (analysis.placeBlocked ? null : `place-not-blocked(blocked=${analysis.place?.blocked ?? "null"})`),
    siteId, siteKey: key,
    prep: { target: prep.target, stand: prep.stand, menuTitle: menuModel.title },
    menu: analysis, pressError,
    phaseBefore: before?.sites?.[key]?.phase ?? null, phaseAfter: after?.sites?.[key]?.phase ?? null,
    leftAfter: after?.sites?.[key]?.left ?? null,
    invBefore: before?.inv ?? null, invAfter: after?.inv ?? null,
    actionAfter: after?.action ?? null,
    toastsBefore, toastsAfter: after?.toasts ?? [], maskToasts: maskAfter?.toasts ?? [],
    stateBefore, stateAfter: after,
  };
}

/**
 * 0425：银行真实施加钻机进入 attempt（消耗 1 drill）→ 离开案点并返回 → 记录阶段/剩余/菜单；
 * 校验无可用「架设钻机」（place 不可用或 wait blocked），阶段按规则保持或重置。
 */
export async function observeDrillConsumedReturn(page, { testInfo = null, reason = "ROW-351-0425", hooks = null } = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const drill = await attemptBankDrill(page, {
    testInfo, reason: `${reason}-drill`,
    hooks: {
      onReady: async (x) => callHook("onDrillReady", x),
      onAttempt: async (x) => callHook("onDrillAttempt", x),
    },
  });
  if (!drill.ok) {
    return { ok: false, stage: drill.stage === "input" ? "input" : "state", reason: drill.reason ?? "drill-attempt-failed", drill, leaveReturn: null };
  }
  await callHook("onBeforeLeave", { drill });
  const lr = await observeLeaveAndReturn(page, { testInfo, reason: `${reason}-leave-return` }).catch((e) => ({ ok: false, stage: "state", reason: String(e?.message ?? e).slice(0, 140) }));
  const menuModel = lr?.after?.menu ? { ok: true, title: lr.after.menu.title ?? "", options: lr.after.menu.options ?? [] } : null;
  const analysis = menuModel ? analyzeVaultMenu(menuModel) : null;
  const placeAvailable = Boolean(analysis?.options?.some((o) => o.id === "place" && !o.blocked));
  const waitBlocked = Boolean(analysis?.options?.some((o) => o.id === "wait" && o.blocked));
  const phaseAfter = lr?.after?.phase ?? null;
  const ok = Boolean(drill.ok && lr?.ok && phaseAfter && ["idle", "attempt", "open"].includes(phaseAfter) && !placeAvailable);
  return {
    ok,
    stage: ok ? "checked" : (lr?.ok ? "result" : (lr?.stage === "input" ? "input" : "state")),
    reason: ok ? null : (lr?.reason ?? `place-available=${placeAvailable} phase=${phaseAfter ?? "null"}`),
    drill: {
      ok: drill.ok, invBefore: drill.invBefore ?? null, invAfter: drill.invAfter ?? null,
      phaseAfter: drill.after?.site?.phase ?? null, leftAfter: drill.after?.site?.left ?? null,
      actionSeen: drill.actionSeen ?? null,
    },
    leaveReturn: lr,
    menu: analysis,
    placeAvailable, waitBlocked,
    phaseAfter: lr?.after?.phase ?? null,
    leftAfter: lr?.after?.left ?? null,
    rule: lr?.rule ?? null,
    invAfter: lr?.after?.inv ?? null,
    state: lr?.state ?? null,
  };
}

/**
 * 0426：仅持 1 把 glasscutter 时在美术馆彩蛋案点真实按 E 使用：消耗 1 把（1→0），egg phase=attempt/left=25，
 * 奖励 imperial_gold_crown 未提前入包。
 */
export async function useSingleGlasscutterOnEgg(page, { testInfo = null, reason = "ROW-351-0426", hooks = null } = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const res = await attemptHeistPlace(page, {
    siteId: EGG_SITE, wantPhase: "attempt", testInfo, reason,
    hooks: {
      onReady: async (x) => callHook("onReady", x),
      onPlaced: async (x) => callHook("onPlaced", x),
    },
  });
  const rewardItem = "imperial_gold_crown";
  const invAfter = res.after?.inv ?? res.state?.inv ?? null;
  const crownAfter = Number(invAfter?.[rewardItem] ?? 0);
  const glassBefore = Number(res.invBefore ?? -1);
  const glassAfter = Number(res.invAfter ?? -1);
  const siteAfter = res.after?.site ?? null;
  const ok = Boolean(res.ok && siteAfter?.phase === "attempt" && glassBefore === 1 && glassAfter === 0);
  return {
    ok,
    stage: res.ok ? "attempt" : (res.stage ?? "phase"),
    reason: ok ? null : (res.reason ?? `glass=${glassBefore}->${glassAfter} phase=${siteAfter?.phase ?? "null"}`),
    attempt: res,
    glassBefore, glassAfter,
    phaseAfter: siteAfter?.phase ?? null,
    leftAfter: siteAfter?.left ?? null,
    crownAfter,
    invBefore: res.before?.site ? res.state?.inv ?? null : null,
    invAfter,
    actionSeen: res.actionSeen ?? null,
    state: res.state ?? null,
  };
}

export default {
  readVaultState, isHeistFreshIdle, isVaultFreshIdle, readVaultMenu, prepareBankSite, analyzeVaultMenu,
  attemptHeistPlace, attemptBankDrill, observeLeaveAndReturn, waitHeistPhase, claimHeistReward, ensureItemCountExact,
  BANK_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE, GOLD_SITE,
  probeMissingToolSite, observeDrillConsumedReturn, useSingleGlasscutterOnEgg,
};
