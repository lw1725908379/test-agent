/**
 * b04-dev-b04-04（ROW-219）专属 flow：罚没箱非空拦截入职、执勤 Tab 受限、警站补给回读、取消→确认下班+恢复校验编排。
 *
 * 产品依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 罚没箱拦截：core/systems/police/index.ts:248-258 roleChangeBlock（policeSalaryValue>0 → CHEST_NOT_EMPTY_TEXT「请先领完执勤奖励」）→ joinPoliceBlock →
 *   deskOptions duty.blocked；core/world/location.ts:3565-3570 blocked 选项直接返回原因不执行 done（不打开 policeEquip）。
 * - Tab 限制：core/systems/playerBagAccess.ts:36-56（police → NOTICE.bagRestricted「个人物品取用受限」）；ui/panels/inventory.ts:682-693
 *   （render 见 bagOpenBlock：g.toast(locked,"warn"); close(); return → 面板不驻留）。
 * - 警站补给：core/systems/police/index.ts:2585-2635 registerInteraction("police_refill")（prompt 补充补给、duration POLICE_REFILL.sec=7s、done refillSupplies→refillAmmo→toast）；
 *   police/loadout.ts:139-168 refillAmmo（备弹补回 kit 配发量 60/360）；police/patrolCars.ts:10-20 refillTrunkBlock（配车默认 locked=true 不拦）。
 * - 下班恢复：police/index.ts:312-350 restore/finishShift；ui/panels/policeDesk.ts:55-125 policeDuty 取消=close / 确认=police.endShift；guide.ts:347-350 endDutyNeedsConfirm。
 */
import { pollUntil } from "./poll.mjs";
import {
  readPoliceState, waitPoliceState, readDeskMenu, actDeskOption, readEquipPanel,
  readDutyDialog, pressTabOnDutyObserve, removeItemViaGm, triggerPoliceRefill,
  waitPanel, readBagPanel,
} from "./b04-dev-b04-01.mjs";
import { endDutyCancelThenConfirmFlow } from "./b04-dev-b04-02.mjs";
import { verifyOffDutyBagRestored } from "./b04-dev-b04-03.mjs";

/** 罚没箱非空（salaryValue>0）时前台尝试「开始执勤」：应被 blocked 拒绝、不打开装备面板、状态不变。 */
export async function verifyBlockedJoinWithChest(page, { deskId, testInfo = null } = {}) {
  const before = await readPoliceState(page);
  if (!before.ok) return { ok: false, stage: "state", reason: before.reason, before };
  if (before.identity !== "civilian") return { ok: false, stage: "identity", reason: `not-civilian:${before.identity}`, before };
  if (Number(before.police?.salaryValue ?? 0) <= 0) return { ok: false, stage: "empty", reason: "salary-chest-empty", before };
  const menu = await readDeskMenu(page, deskId);
  const duty = (menu.options ?? []).find((o) => o.id === "duty") ?? null;
  const blocked = String(duty?.blocked ?? "");
  const actRes = await actDeskOption(page, deskId, "duty");
  const settled = await pollUntil(async () => ({
    st: await readPoliceState(page),
    equip: await readEquipPanel(page),
    dutyDialog: await readDutyDialog(page),
  }), (x) => Boolean(x?.st?.ok && x.equip && x.dutyDialog), { timeoutMs: 1_500, pollMs: 120, label: "b04-blocked-join-window", log: false });
  await page.waitForTimeout(900).catch(() => undefined);
  const after = await readPoliceState(page);
  const equip = await readEquipPanel(page);
  const dutyDialog = await readDutyDialog(page);
  const rejected = Boolean(actRes.ok === false || String(actRes.ack ?? "").length > 0 || String(actRes.errorText ?? "").length > 0);
  const unchanged = Boolean(
    after.ok && after.identity === "civilian" && after.police?.shift === null
    && JSON.stringify(after.equip) === JSON.stringify(before.equip)
    && JSON.stringify(after.invCounts) === JSON.stringify(before.invCounts)
    && Number(after.police?.salaryValue ?? 0) === Number(before.police?.salaryValue ?? 0),
  );
  const ok = Boolean(
    duty && String(duty.text ?? "").includes("开始执勤") && blocked.trim().length > 0 && blocked.includes("执勤奖励")
    && rejected && !equip.panelVisible && !dutyDialog.panelVisible && unchanged,
  );
  return {
    ok, menu, duty, blockedText: blocked || null, act: actRes, equip, dutyDialog,
    before, after, unchanged, rejected, settledSamples: settled.samples ?? null,
    reason: !duty ? "duty-option-missing"
      : !String(duty.text ?? "").includes("开始执勤") ? `duty-text:${duty.text}`
        : !blocked.trim() ? "duty-not-blocked"
          : !blocked.includes("执勤奖励") ? `unexpected-blocked:${blocked}`
            : !rejected ? "command-not-rejected"
              : equip.panelVisible ? "equip-panel-opened"
                : dutyDialog.panelVisible ? "duty-dialog-opened"
                  : !unchanged ? "state-changed" : null,
  };
}

/** 执勤中真实按 Tab 并观察受限（toast「个人物品取用受限」+ inventory 面板不驻留）。 */
export async function tabRestrictedOnDuty(page, { testInfo = null } = {}) {
  const res = await pressTabOnDutyObserve(page, { testInfo, reason: "b04-04-tab-duty" });
  const before = res.before;
  const after = res.after;
  const ok = Boolean(
    res.ok && res.restrictedToast && !res.bagAfter?.panelVisible
    && before?.identity === "police" && after?.identity === "police" && after?.police?.shift,
  );
  return {
    ...res, ok,
    reason: res.restrictedToast ? "inventory-panel-still-visible" : "restricted-toast-missing",
  };
}

/**
 * 警站补给站真实 E/交互：可选先 GM 移除 1 发 pistol_ammo_1 制造缺口（setup），再触发「补充补给」，
 * 校验菜单可用、动作启动并完成、备弹回到缺口前（或已满保持）、出现补满提示。
 */
export async function refillAtStationAndReadback(page, { testInfo = null, makeGap = true, reason = "b04-04-refill", onBeforeTrigger = null, onAfter = null } = {}) {
  const before = await readPoliceState(page);
  if (!before.ok) return { ok: false, stage: "state", reason: before.reason, before };
  if (before.identity !== "police" || !before.police?.shift) return { ok: false, stage: "identity", reason: `not-on-duty:${before.identity}`, before };
  let gap = null;
  if (makeGap) gap = await removeItemViaGm(page, "pistol_ammo_1", 1, { retries: 2 });
  if (typeof onBeforeTrigger === "function") {
    const ammoNow = Number((await readPoliceState(page))?.invCounts?.pistol_ammo_1 ?? 0) || 0;
    await onBeforeTrigger({ before, gap, ammoNow }).catch(() => undefined);
  }
  const refill = await triggerPoliceRefill(page, { testInfo, reason });
  const after = refill.after ?? (await readPoliceState(page));
  if (typeof onAfter === "function") await onAfter(refill, { after }).catch(() => undefined);
  const ammoBefore = Number(before.invCounts?.pistol_ammo_1 ?? 0) || 0;
  const ammoAfter = Number(after.invCounts?.pistol_ammo_1 ?? 0) || 0;
  const gapOk = !makeGap || (gap?.ok === true && Number(gap?.after) === ammoBefore - 1);
  const restored = gap?.ok ? ammoAfter === ammoBefore : ammoAfter >= ammoBefore;
  const toastOk = Boolean(refill.toast) || (Array.isArray(refill.freshToasts) && refill.freshToasts.length > 0);
  const ok = Boolean(
    refill.ok && refill.actionGone === true && (!makeGap || gapOk) && restored && toastOk,
  );
  return {
    ...refill, ok, gap, gapOk, restored, toastOk, ammoBefore, ammoAfter,
    reason: !refill.spot?.ok ? `refill-stand:${refill.spot?.reason ?? "unknown"}`
      : !refill.actionGone ? "action-not-complete"
        : !gapOk ? `ammo-gap-failed:${gap?.res?.error ?? gap?.res?.reason ?? "unknown"}`
          : !restored ? `ammo-not-restored(${ammoBefore}->${ammoAfter})`
            : !toastOk ? "refill-toast-missing" : null,
  };
}

/**
 * 取消→确认下班 + 恢复核对（RN-0266/0271共用）：执行取消/确认流程，再以 Tab 打开背包验证私人装备恢复、
 * 配发装备收回；返回各阶段观测与基线比较。
 */
export async function endDutyCancelConfirmAndVerifyRestore(page, { deskId, baseline, testInfo = null, hooks = {}, keepBagOpen = false } = {}) {
  const flow = await endDutyCancelThenConfirmFlow(page, { deskId, timeoutMs: 15_000, ...(hooks ?? {}) });
  if (!flow.ok) return { ok: false, stage: "cancel-confirm-flow", reason: flow.reason, flow };
  const restore = await verifyOffDutyBagRestored(page, { baseline, testInfo, keepOpen: keepBagOpen });
  const ok = Boolean(flow.ok && restore.ok);
  return {
    ok, flow, restore,
    reason: !flow.ok ? flow.reason : !restore.ok ? restore.reason : null,
  };
}

/** 关闭 loot/inventory 残留并回读身份（供 04 cleanup 使用）。 */
export async function closeRowPanels(page, { testInfo = null } = {}) {
  const closed = {};
  for (const id of ["loot", "inventory", "policeEquip", "policeDuty", "policedesk"]) {
    try {
      const { closePanel } = await import("./b01-dev-b01-01.mjs");
      await closePanel(page, id, { testInfo });
      closed[id] = true;
    } catch { closed[id] = false; }
  }
  const bag = await readBagPanel(page);
  const st = await waitPoliceState(page, () => true, { timeoutMs: 1_500, pollMs: 150, label: "b04-04-state" }).catch(() => ({ state: null }));
  return { closed, bag, state: st.state };
}
