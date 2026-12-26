/**
 * b04-dev-b04-02（ROW-217）专属 flow：警徽门槛列校验 / 付费档切换扣徽编排 / 结束执勤取消→确认流程。
 *
 * 复用 b04-dev-b04-01.mjs 的只读状态与面板/前台动作；产品依据：
 * - presetBlock / presetOffer（core/systems/police/index.ts:618-701）：付费档 badgeNeed>0 且 badgesOwned<=0 → 状态 unavailable、
 *   原因「警徽库里没有这档警徽」；UI 列 data-state=blocked、按钮 disabled、.rn-pc-pe-reason 可见（profile-onboard 不弹 toast）；
 * - selectPreset / payBadge / presetSwitchWarning（:646-742）：付费→另一付费触发 PAID_SWITCH_WARNING 两步确认，成功后扣 1 枚对应警徽并整套替换；
 * - policeDuty 面板（ui/panels/policeDesk.ts:55-125）：取消=close（不下班），确认=g.act("police.endShift") → finishShift/restore 恢复私人装备并 civilian。
 */
import { pollUntil } from "./poll.mjs";
import {
  readPoliceState, waitPoliceState, readEquipPanel, waitEquipPanel, rawClickEquipColumn,
  choosePresetInPanel, openEndDutyViaDesk, readDutyDialog, clickDutyButton,
  waitPanel, waitOffDuty, badgeOwned, BADGE_ITEMS,
} from "./b04-dev-b04-01.mjs";

export function columnOf(panel, preset) {
  return (panel?.columns ?? []).find((c) => c.preset === preset) ?? null;
}

/** 等列状态+picked/费用条件满足；返回面板。 */
export async function waitEquipColumn(page, preset, predicate, { timeoutMs = 4_000, pollMs = 120 } = {}) {
  const res = await waitEquipPanel(page, (p) => {
    const col = columnOf(p, preset);
    return Boolean(col && predicate(col, p));
  }, { timeoutMs, pollMs, label: `b04-col-${preset}` });
  return { ok: res.ok, panel: res.panel, column: columnOf(res.panel, preset), ms: res.ms ?? null, reason: res.reason ?? null };
}

/**
 * 真实选择一档并确认（可带付费切换警告），等待权威 shift.preset 落库。
 * 返回前后警徽持有（按源口径 stash + ownInv/g.p.inv）及点击轨迹。
 */
export async function selectPresetAndAwait(page, {
  preset, expectWarning = false, deskId = null, timeoutMs = 12_000, reuseOpenPanel = true,
} = {}) {
  const before = await readPoliceState(page);
  if (!before.ok) return { ok: false, stage: "state", reason: before.reason, before };
  const tier = Number(presetTierOf(preset));
  const ownedBefore = tier > 0 ? badgeOwned(before, tier) : null;
  const choice = await choosePresetInPanel(page, { preset, expectWarning, deskId, reuseOpenPanel });
  if (!choice.ok) return { ok: false, stage: "choose", reason: choice.reason, choice, before, ownedBefore };
  const landed = await waitPoliceState(page, (s) => s.police?.shift?.preset === preset, { timeoutMs, pollMs: 200, label: `b04-preset-${preset}` });
  const after = landed.state ?? (await readPoliceState(page));
  const ownedAfter = tier > 0 ? badgeOwned(after, tier) : null;
  return {
    ok: Boolean(landed.ok),
    reason: landed.ok ? null : "preset-not-landed",
    preset, expectWarning, choice, before, after,
    warningSeen: choice.warningSeen === true,
    warningText: choice.warningText ?? "",
    badgeTier: tier > 0 ? tier : null,
    ownedBefore, ownedAfter,
    panelAfter: await readEquipPanel(page),
  };
}

export function presetTierOf(preset) {
  return ({
    patrol: 0, sergeant_1: 1, sergeant_2: 1, lieutenant_2: 2, captain: 3,
  })[preset] ?? 0;
}

/**
 * 校验「无警徽付费档」：列 blocked + 按钮 disabled + 可见非空原因 + 费用 held 0/need 1，
 * 并真实点击禁用按钮/列（不触发命令），确认面板/权威状态均未改变。
 */
export async function verifyBlockedPaidPreset(page, { preset, deskId = null } = {}) {
  let panel = await readEquipPanel(page);
  if (!panel.panelVisible && deskId) {
    const { openEquipPanelViaDesk } = await import("./b04-dev-b04-01.mjs");
    const opened = await openEquipPanelViaDesk(page, { deskId });
    if (!opened.ok) return { ok: false, reason: opened.reason ?? "panel-not-open", before: null };
    panel = opened.panel;
  }
  const before = await readPoliceState(page);
  if (!before.ok) return { ok: false, reason: before.reason, panel };
  const col = columnOf(panel, preset);
  if (!col) return { ok: false, reason: `preset-column-missing:${preset}`, panel, before };
  const blockedOk = col.state === "blocked" && col.selectDisabled === true && col.reasonVisible === true && String(col.reason ?? "").trim().length > 0;
  const costOk = String(col.costMain ?? "").trim() === "0" && (col.costNeedVisible ? String(col.costNeed ?? "").trim() === "/1" : /\/1$/.test(String(col.costMain ?? "").trim()));
  const click = await rawClickEquipColumn(page, preset);
  await page.waitForTimeout(450).catch(() => undefined);
  const panelAfter = await readEquipPanel(page);
  const after = await readPoliceState(page);
  const colAfter = columnOf(panelAfter, preset);
  const stateUnchanged = Boolean(
    before.identity === after.identity
    && before.police?.shift?.preset === after.police?.shift?.preset
    && JSON.stringify(before.equip) === JSON.stringify(after.equip)
    && JSON.stringify(before.invCounts) === JSON.stringify(after.invCounts)
    && JSON.stringify(before.police?.badges ?? null) === JSON.stringify(after.police?.badges ?? null)
    && before.police?.shift?.earnings === after.police?.shift?.earnings,
  );
  const panelUnchanged = Boolean(colAfter && colAfter.state === "blocked" && colAfter.selectDisabled === true);
  return {
    ok: Boolean(blockedOk && costOk && click.ok && stateUnchanged && panelUnchanged),
    blockedOk, costOk, click, stateUnchanged, panelUnchanged,
    column: col, columnAfter: colAfter, before, after, panel, panelAfter,
    reason: !blockedOk ? "column-not-blocked-or-reason-hidden" : !costOk ? "badge-cost-not-zero-of-one" : !click.ok ? "click-failed" : !stateUnchanged ? "state-changed" : !panelUnchanged ? "panel-state-changed" : null,
  };
}

/** 找当前面板中 badgeHave=0 的付费列（供 RN-0263 动态选档）。 */
export function pickUnaffordablePaidPreset(panel, state) {
  const paid = ["sergeant_1", "sergeant_2", "lieutenant_2", "captain"];
  for (const preset of paid) {
    const col = columnOf(panel, preset);
    if (!col || col.state === "inUse") continue;
    const tier = presetTierOf(preset);
    if (tier > 0 && badgeOwned(state, tier) === 0) return preset;
  }
  return null;
}

/**
 * 结束执勤「先取消再确认」完整流程（真实点击 cancel → 仍执勤装备不变 → 再次打开 → 点击 confirm → 下班）。
 * 返回每一步观测；若 skipEndDuty=true（无确认框）由调用方预判 state skip，此处打开失败会返回 reason。
 */
export async function endDutyCancelThenConfirmFlow(page, { deskId, timeoutMs = 15_000, onDialog1 = null, onAfterCancel = null, onDialog2 = null, onOffDuty = null } = {}) {
  const before = await readPoliceState(page);
  if (!before.ok) return { ok: false, stage: "state", reason: before.reason, before };
  const open1 = await openEndDutyViaDesk(page, { deskId });
  if (!open1.ok || open1.via !== "dialog") {
    return { ok: false, stage: "open-dialog-1", reason: open1.reason ?? `via:${open1.via}`, open1, before };
  }
  const dialog1 = await readDutyDialog(page);
  if (typeof onDialog1 === "function") await onDialog1({ state: before, dialog1 }).catch(() => undefined);
  const cancelClick = await clickDutyButton(page, "cancel");
  const closed1 = await waitPanel(page, "policeDuty", { visible: false, timeoutMs: 4_000 });
  const afterCancel = await readPoliceState(page);
  const stillOnDuty = Boolean(afterCancel.ok && afterCancel.identity === "police" && afterCancel.police?.shift?.preset === before.police?.shift?.preset);
  const equipUnchanged = JSON.stringify(afterCancel.equip) === JSON.stringify(before.equip)
    && JSON.stringify(afterCancel.invCounts) === JSON.stringify(before.invCounts);
  if (typeof onAfterCancel === "function") await onAfterCancel({ afterCancel, closed1, stillOnDuty, equipUnchanged }).catch(() => undefined);
  const open2 = await openEndDutyViaDesk(page, { deskId });
  if (!open2.ok || open2.via !== "dialog") {
    return {
      ok: false, stage: "open-dialog-2", reason: open2.reason ?? `via:${open2.via}`,
      before, dialog1, cancelClick, closed1, afterCancel, stillOnDuty, equipUnchanged, open2,
    };
  }
  const dialog2 = await readDutyDialog(page);
  if (typeof onDialog2 === "function") await onDialog2({ dialog2 }).catch(() => undefined);
  const confirmClick = await clickDutyButton(page, "confirm");
  const off = await waitOffDuty(page, { timeoutMs });
  const finalState = off.state ?? (await readPoliceState(page));
  const panelClosed = await waitPanel(page, "policeDuty", { visible: false, timeoutMs: 3_000 }).then((r) => r.ok).catch(() => false);
  if (typeof onOffDuty === "function") await onOffDuty({ finalState, off, panelClosed }).catch(() => undefined);
  return {
    ok: Boolean(cancelClick.ok && closed1.ok && stillOnDuty && equipUnchanged && confirmClick.ok && off.ok),
    stage: null,
    before, dialog1, cancelClick, closed1, afterCancel, stillOnDuty, equipUnchanged,
    open2, dialog2, confirmClick, off, finalState, panelClosed,
    reason: !cancelClick.ok ? "cancel-click-failed"
      : !closed1.ok ? "dialog-not-closed-after-cancel"
        : !stillOnDuty ? "not-on-duty-after-cancel"
          : !equipUnchanged ? "equip-changed-after-cancel"
            : !confirmClick.ok ? "confirm-click-failed"
              : !off.ok ? "not-off-duty-after-confirm" : null,
  };
}
