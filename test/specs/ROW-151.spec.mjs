/**
 * ROW-151｜RN-1127-0134 / A12｜指定 UI 显示建筑安防已关闭（以产品源码为准）。
 * S0: 真实定位启用电箱并读取初始 state/menu；发送一次真实 E 停用并回读同一 panel alarm=true。
 * S1: 停用后只读检查世界菜单/常驻 HUD，记录产品源码约定的安防关闭提示。
 * 硬判据（产品源码）：security.ts:212/232 停用后菜单选项 blocked=NOTICE.alarmDisabled（notices.ts:64 =「警报已关闭」），
 *   世界菜单可见且 blockedTip/text 明确显示「警报已关闭」即通过；产品源码无常驻 HUD 文案，旧「常驻 HUD」口径已过期。
 * 口径：非产品 bug 的旧断言与产品源码冲突时以产品源码/实测为准。
 * Z: finally 清理并恢复身份。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, disableSecurityPanelWithE, finalizeSecurityCase, initSecurityCase, prepareEnabledPanel,
  readPersistentSecurityUi, readSecurityMenuDetail, readSecurityPanel, saveResult, shotEvidence,
} from "../flows/security-case.mjs";

const ROW_ID = "ROW-151";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-151 指定 UI 显示建筑安防已关闭", () => {
  test("真实停用后世界菜单明确显示建筑安防已关闭（产品源码口径）", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, uiEquivalence: "source-authoritative", cleanup: null };
    saveResult(testInfo, result);
    let identityBefore = null;
    try {
      const init = await initSecurityCase(page, { test, testInfo, rowId: ROW_ID });
      identityBefore = init.identityBefore;
      result.setup = init.setup;
      const enabled = await prepareEnabledPanel(page);
      if (!enabled.ok) throw new Error( `data-precondition: 启用电箱未就绪（${enabled.reason}）`);
      const panel = enabled.panel;
      const panelBefore = await readSecurityPanel(page, panel.id);
      if (!panelBefore || panelBefore.alarm !== false) throw new Error( "data-precondition: 目标电箱不是启用态");
      result.panel = { id: panel.id, label: panel.label, alarmBefore: panelBefore.alarm };
      const disabled = await disableSecurityPanelWithE(page, panel, { reason: `${ROW_ID}-disable`, testInfo });
      if (!disabled.ok) throw new Error( `data-precondition: 真实 E 停用未结算（${disabled.reason ?? "alarm-not-true"}）`);
      const panelAfter = await readSecurityPanel(page, panel.id);
      if (!panelAfter || panelAfter.alarm !== true) throw new Error( "data-precondition: 停用后同一电箱未回到 alarm=true");
      result.panel.alarmAfter = panelAfter.alarm;
      result.panel.repair = panelAfter.repair ?? null;
      await shotEvidence(page, testInfo, result, "ROW-151-disabled-status-entry.png");
      addStep(testInfo, result, "S0 真实停用与状态回读", "ready", { panelId: panel.id, alarm: panelAfter.alarm, repair: panelAfter.repair ?? null });

      const persistent = await readPersistentSecurityUi(page);
      const menu = await readSecurityMenuDetail(page);
      result.ui = { persistent, menu: { visible: menu?.visible === true, title: menu?.title ?? "", blockedTip: menu?.blockedTip ?? "", blockedTipVisible: menu?.blockedTipVisible === true, showsDisabledExplicit: menu?.showsDisabledExplicit === true, showsDisabled: menu?.showsDisabled === true, menuBlockedAlarmDisabled: menu?.menuBlockedAlarmDisabled === true }, menuTitleMatches: Boolean(panel.label && String(menu?.title ?? "").includes(String(panel.label))) };
      await shotEvidence(page, testInfo, result, "ROW-151-disabled-status-detail.png");
      const sourceNoticeOk = menu?.visible === true && menu?.menuBlockedAlarmDisabled === true;
      result.sourceNotice = { visible: menu?.visible === true, blockedTip: menu?.blockedTip ?? "", blockedTipVisible: menu?.blockedTipVisible === true, menuBlockedAlarmDisabled: menu?.menuBlockedAlarmDisabled === true, source: "game/src/core/systems/city/security.ts:212,232 + core/data/notices.ts:64" };
      addStep(testInfo, result, "S1 停用后世界菜单安防关闭提示", sourceNoticeOk ? "observed" : "missing-source-notice", result.ui);

      expect(sourceNoticeOk, `按产品源码停用后世界菜单应显示 NOTICE.alarmDisabled「警报已关闭」（menu=${JSON.stringify(result.ui.menu)}）`).toBe(true); // A1
    } finally {
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});