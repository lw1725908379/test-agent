/**
 * ROW-149｜RN-1127-0133 / A10｜启用电箱菜单的当前状态表达。
 * S0: 真实定位启用电箱并打开只读世界菜单，回读同一 panel alarm=false 且标题绑定设备。
 * S1: 只读读取 DOM 与 loc.menuOf 模型，不发送 E；产品源码对 alarm=false 返回唯一可用「停用电箱」选项，不提供显式「安防已启用」文案。
 * 硬判据：世界菜单可见且标题绑定同一电箱；启用态面板显示唯一、选中、可用的「停用电箱」选项（action=use、blocked=null、disabled=false）；不要求不存在的显式启用文案。
 * 口径边界：启用电箱状态由可用「停用电箱」操作表达，而非「已启用」文本。
 * 口径依据：产品 city_alarm 世界菜单标题固定「报警电箱」（game/src/core/systems/city/security.ts:277）、唯一选项文案「停用电箱」（:302），
 *   DOM 由 game/src/ui/hudEquipment.ts:241,253 与 game/src/ui-components/web/hud/interaction-menu/index.ts:199-200 渲染；
 *   loc.def.inter[].label「安保电箱」只是物件名（game/src/core/locations/miami-buildings.gen.json:20062-20065），
 *   旧脚本用它正对/匹配菜单标题以及用「停用」全等选项文案已过期，故按产品菜单标题正对并回读模型标题与 panelId 绑定。
 * Z: finally 恢复身份与收尾截图。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, finalizeSecurityCase, initSecurityCase, readSecurityMenuDetail,
  readSecurityPanel, saveResult, shotEvidence,
} from "../flows/security-case.mjs";
import { computeSecurityPanelStand, listSecurityPanels, prepareSecurityPanelMenu } from "../flows/security-panel.mjs";

const ROW_ID = "ROW-149";
const PANEL_MENU_TITLE = "报警电箱";
const PANEL_DISABLE_TEXT = "停用电箱";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-149 启用电箱菜单的当前状态表达", () => {
  test("启用电箱菜单应显示唯一可用的停用选项", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, cleanup: null };
    saveResult(testInfo, result);
    let identityBefore = null;
    try {
      const init = await initSecurityCase(page, { test, testInfo, rowId: ROW_ID });
      identityBefore = init.identityBefore;
      result.setup = init.setup;
      const panels = await listSecurityPanels(page);
      const enabled = panels.filter((item) => item.alarm === false)
        .sort((a, b) => Number(b.id === "miami_density_B62_panel") - Number(a.id === "miami_density_B62_panel"));
      let ready = null;
      for (const candidate of enabled) {
        const computed = await computeSecurityPanelStand(page, candidate, { distance: 1.5 });
        if (!computed.ok) continue;
        const prepared = await prepareSecurityPanelMenu(page, { ...candidate, label: PANEL_MENU_TITLE }, { distance: 1.5, computed });
        if (prepared.ok) { ready = { panel: candidate, menu: prepared.menu }; break; }
      }
      if (!ready) throw new Error( "data-precondition: 启用电箱只读菜单未就绪（no-enabled-panel-with-stand-and-menu）");
      const panel = ready.panel;
      const panelBefore = await readSecurityPanel(page, panel.id);
      if (!panelBefore || panelBefore.alarm !== false) throw new Error( "data-precondition: 目标电箱不是启用态");
      const detail = await readSecurityMenuDetail(page);
      const preparedMenu = ready.menu;
      const titleMatches = Boolean(
        String(detail?.title ?? "").includes(PANEL_MENU_TITLE)
        && String(preparedMenu?.model?.title ?? "").includes(PANEL_MENU_TITLE)
        && preparedMenu?.panelId === panel.id,
      );
      result.panel = { id: panel.id, label: panel.label, alarm: panelBefore.alarm };
      result.menu = {
        visible: detail?.visible === true,
        title: detail?.title ?? "",
        text: detail?.text ?? "",
        options: detail?.options ?? [],
        showsEnabledExplicit: detail?.showsEnabledExplicit === true,
        titleMatches,
        domModelReady: preparedMenu?.ready === true,
        modelPanelId: preparedMenu?.panelId ?? null,
        modelTitle: preparedMenu?.model?.title ?? "",
        modelOptions: preparedMenu?.model?.options ?? [],
      };
      await shotEvidence(page, testInfo, result, "ROW-149-enabled-status-entry.png");
      addStep(testInfo, result, "S0 启用电箱界面与状态回读", "ready", { panelId: panel.id, alarm: panelBefore.alarm, titleMatches });
      await shotEvidence(page, testInfo, result, "ROW-149-enabled-status-detail.png");
      addStep(testInfo, result, "S1 启用电箱菜单状态表达", preparedMenu?.ready ? "observed" : "menu-not-ready", {
        text: detail?.text,
        options: detail?.options?.map((o) => o.text),
        showsEnabledExplicit: detail?.showsEnabledExplicit === true,
        domModelReady: preparedMenu?.ready === true,
        modelOptions: preparedMenu?.model?.options?.map((o) => ({ id: o.id, text: o.text, blocked: o.blocked, missingTool: o.missingTool })),
      });

      expect(detail?.visible === true && titleMatches, `同一启用电箱的只读菜单应可见且标题绑定设备（visible=${detail?.visible}, title=${detail?.title}）`).toBe(true); // A1
      const fullOption = preparedMenu?.model?.options?.[0] ?? null;
      const disableOptionMatches = Boolean(
        detail?.visible === true
        && titleMatches
        && preparedMenu?.ready === true
        && detail?.options?.length === 1
        && detail.options[0]?.text === PANEL_DISABLE_TEXT
        && detail.options[0]?.action === "use"
        && detail.options[0]?.selected === true
        && detail.options[0]?.disabled === false
        && preparedMenu?.model?.options?.length === 1
        && fullOption?.id === "use"
        && fullOption?.text === PANEL_DISABLE_TEXT
        && fullOption?.blocked == null
        && !fullOption?.missingTool,
      );
      expect(disableOptionMatches, `启用电箱菜单应显示唯一、选中、可用的「停用电箱」选项（options=${JSON.stringify(detail?.options)}，model=${JSON.stringify(preparedMenu?.model?.options ?? null)}）`).toBe(true); // A2
    } finally {
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});
