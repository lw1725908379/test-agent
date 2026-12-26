/**
 * ROW-148｜RN-1127-0133 / A09｜电箱交互界面出现。
 * S0: 启用电箱（产品世界菜单标题「报警电箱」，game/src/core/systems/city/security.ts:277；def.label「安保电箱」只是物件名），
 *     计算可走侧 1.5m 站位；先放到 >4.5m 的隐藏站位，确认世界菜单不可见（无 E）。
 * S1: 不发 E，改用同一电箱合法 1.5m 站位/朝向，确认同一设备世界菜单从无到有；记录面板 ID/标题绑定。
 * 硬判据：隐藏站位不可见、合法站位可见且为同一设备；只露出世界菜单，UI 等价性 pending-confirmation。
 * Z: finally 恢复身份、收尾图。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, finalizeSecurityCase, initSecurityCase, openSecurityPanelMenuReadOnly,
  preparePanelHiddenStand, readSecurityMenuDetail, readSecurityPanel, saveResult, shotEvidence,
} from "../flows/security-case.mjs";
import { computeSecurityPanelStand, listSecurityPanels, prepareSecurityPanelMenu } from "../flows/security-panel.mjs";

const ROW_ID = "ROW-148";
const PANEL_MENU_TITLE = "报警电箱";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-148 电箱交互界面出现", () => {
  test("同一启用电箱的世界菜单从不可见到可见", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, uiEquivalence: "pending-confirmation", cleanup: null };
    saveResult(testInfo, result);
    let identityBefore = null;
    try {
      const init = await initSecurityCase(page, { test, testInfo, rowId: ROW_ID });
      identityBefore = init.identityBefore;
      result.setup = init.setup;
      const panels = await listSecurityPanels(page);
      const enabled = panels.filter((item) => item.alarm === false)
        .sort((a, b) => Number(b.id === "miami_density_B62_panel") - Number(a.id === "miami_density_B62_panel"));
      let panel = null;
      let computed = null;
      for (const candidate of enabled) {
        const stand = await computeSecurityPanelStand(page, candidate, { distance: 1.5 });
        if (!stand.ok) continue;
        const menuPanel = { ...candidate, label: PANEL_MENU_TITLE };
        const menu = await prepareSecurityPanelMenu(page, menuPanel, { distance: 1.5, computed: stand });
        if (!menu.ok) continue;
        panel = menuPanel;
        computed = stand;
        break;
      }
      if (!panel || !computed) throw new Error( "data-precondition: 启用电箱未就绪（no-enabled-panel-with-stand-and-menu）");
      const panelBefore = await readSecurityPanel(page, panel.id);
      if (!panelBefore || panelBefore.alarm !== false) throw new Error( "data-precondition: 目标电箱不是启用态");
      result.panel = { id: panel.id, label: panel.label, alarm: panelBefore.alarm };

      const hiddenStand = await preparePanelHiddenStand(page, panel, { computed, minDistance: 4.5 });
      if (!hiddenStand.ok) throw new Error( `data-precondition: 无法站到隐藏站位（${hiddenStand.reason}）`);
      const hiddenDetail = await readSecurityMenuDetail(page);
      result.hidden = { stand: hiddenStand.point, distance: hiddenStand.distance, detail: hiddenDetail };
      await shotEvidence(page, testInfo, result, "ROW-148-interaction-hidden.png");
      addStep(testInfo, result, "S0 隐藏站位确认菜单不可见", hiddenDetail.visible ? "unexpected-visible" : "ready", { panelId: panel.id, visible: hiddenDetail.visible, distance: hiddenStand.distance });

      const prepared = await prepareSecurityPanelMenu(page, panel, { distance: 1.5, computed });
      if (!prepared.ok) throw new Error( `data-precondition: 合法站位未露出世界菜单（${prepared.reason}）`);
      const visibleDetail = await readSecurityMenuDetail(page);
      const titleMatches = Boolean(panel.label && String(visibleDetail.title ?? "").includes(String(panel.label)));
      result.visible = { detail: visibleDetail, titleMatches, stand: computed.stand };
      await shotEvidence(page, testInfo, result, "ROW-148-interaction-visible.png");
      addStep(testInfo, result, "S1 同一设备世界菜单可见", visibleDetail.visible ? "observed" : "failed", { panelId: panel.id, title: visibleDetail.title, titleMatches, options: visibleDetail.options?.map((o) => o.text) });

      expect(hiddenDetail.visible, "隐藏站位不应显示世界菜单").toBe(false); // A1
      expect(visibleDetail.visible, "合法站位应显示同一电箱的世界菜单").toBe(true); // A2
      expect(titleMatches, `可见菜单标题应绑定同一电箱（title=${visibleDetail.title}, label=${panel.label}）`).toBe(true); // A3
    } finally {
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});
