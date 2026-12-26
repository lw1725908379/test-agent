/**
 * ROW-164｜RN-1127-0141｜砸开展柜后出现破损表现。
 * S0：initSecurityCase(roam/迈阿密) → 枚举新鲜 Studio city_display（break_glass 类别，带 data.glass）；
 *     逐个尝试合法站位/菜单，直到准备成功；核对标题=蓝图名（数码展柜/珠宝展柜）且唯一可用「砸开」option（id=break、blocked=null）。
 * S1：记录破前目标状态 / brokenGlass / 警报与通缉基线；真实按 E 选择砸开。
 *     源码 break_glass 默认 durationSec=0，无动作条；轮询 data.broken=true / unlocked=true / displayLeft=stepLeft=stepMax=steps（3）。
 * S2：回读破损表现：brokenGlass 命中目标 glass（精确 tag 或 tag#all）；回读后续菜单出现唯一可用「拿取」（id=take），
 *     表示柜内物品变为可拿取状态（Studio 不生成 _item_N 散件）。
 *     破玻可能触发建筑警报/犯罪分副作用，只记录不判失败、不清理。
 * 硬判据：①展柜菜单为可用「砸开」；②真实 E 后 broken=true 且 displayLeft=stepLeft=stepMax=3、looted=false；
 *        ③目标玻璃进入 brokenGlass；④破后菜单为可用「拿取」。
 * Skip：无新鲜 break_glass 展柜 / 展柜无 data.glass / 合法站位失败 / 菜单未就绪 / oracle-invalid。
 * 证据：ROW-164-menu.png、ROW-164-broken.png、ROW-164-glass.png、ROW-164-cleanup.png、result.json。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, finalizeSecurityCase, initSecurityCase, saveResult, shotEvidence,
} from "../flows/security-case.mjs";
import {
  blueprintName, displayStepsOf, findStudioDisplay, pressInteractE, prepareCityLootStand,
  readAlarmSnapshot, readBrokenGlass, readCityLootTarget, readLootMenu, waitState,
} from "../flows/loot-interact.mjs";

const ROW_ID = "ROW-164";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-164 砸开展柜后出现破损表现", () => {
  test("展柜砸开后破损状态、玻璃表现与可拿取菜单", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, cleanup: null };
    saveResult(testInfo, result);
    let identityBefore = null;
    try {
      const init = await initSecurityCase(page, { test, testInfo, rowId: ROW_ID });
      identityBefore = init.identityBefore;
      result.setup = init.setup;
      const foundWait = await waitState(
        page,
        (p) => findStudioDisplay(p, { preferBlueprint: "bp_display_electronics" }),
        (found) => Boolean(found?.ok && found.displays?.length),
        { timeoutMs: 10_000, pollMs: 250 },
      );
      const found = foundWait.state;
      if (!found?.ok || !found.displays?.length) throw new Error( "data-precondition: 无新鲜 Studio break_glass 展柜");
      const candidates = found.displays.filter((entry) => entry.glass);
      if (!candidates.length) throw new Error( "data-precondition: 新鲜 Studio 展柜均无 data.glass（无法验证玻璃破损表现）");

      let target = null;
      let prepared = null;
      for (const candidate of candidates.slice(0, 12)) {
        const attempt = await prepareCityLootStand(page, candidate, { distance: 1.2 });
        if (attempt.ok && attempt.menu?.modelOption?.text === "砸开" && attempt.menu?.modelOption?.id === "break") {
          target = candidate;
          prepared = attempt;
          break;
        }
      }
      if (!target || !prepared) throw new Error( "data-precondition: 无可用合法站位/菜单的 Studio 展柜");
      const stepsInfo = displayStepsOf(target.blueprintId);
      const steps = stepsInfo.steps;
      const expectedTitle = blueprintName(target.blueprintId) ?? target.label;
      const menu = prepared.menu;
      const option = menu?.modelOption ?? null;
      const breakMenuReady = Boolean(menu?.modelReady
        && menu.modelTitle === expectedTitle
        && menu.options?.length === 1
        && option?.text === "砸开"
        && option?.id === "break"
        && option?.blocked == null
        && !option?.missingTool);
      const alarmBefore = await readAlarmSnapshot(page).catch(() => null);
      const glassBefore = await readBrokenGlass(page, target.glass);
      result.target = { id: target.id, label: target.label, blueprintId: target.blueprintId, glass: target.glass, steps, stepsInfo };
      result.menu = { modelTitle: menu?.modelTitle, domTitle: menu?.domTitle, options: menu?.options ?? [], breakMenuReady };
      result.before = {
        target: await readCityLootTarget(page, target.id),
        glass: glassBefore,
        alarm: alarmBefore ? { wanted: alarmBefore.run?.wanted ?? null, sources: alarmBefore.sources ?? [] } : null,
      };
      await shotEvidence(page, testInfo, result, "ROW-164-menu.png");
      addStep(testInfo, result, "S0 展柜与砸开菜单就绪", breakMenuReady ? "ready" : "menu-not-ready", {
        target: target.id, blueprintId: target.blueprintId, glass: target.glass, menu: result.menu,
      });
      expect(breakMenuReady, `展柜菜单应为唯一可用「砸开」（model=${JSON.stringify(menu?.options ?? null)} title=${menu?.modelTitle ?? ""}）`).toBe(true); // A1

      await pressInteractE(page, { reason: `${ROW_ID}-break-E`, testInfo });
      const brokenWait = await waitState(
        page,
        (p) => readCityLootTarget(p, target.id),
        (state) => Boolean(state
          && state.broken === true
          && state.unlocked === true
          && state.looted === false
          && state.displayLeft === steps
          && state.stepLeft === steps
          && state.stepMax === steps),
        { timeoutMs: 6_000, pollMs: 100 },
      );
      const afterTarget = brokenWait.state ?? await readCityLootTarget(page, target.id);
      const glassAfter = await readBrokenGlass(page, target.glass);
      const alarmAfter = await readAlarmSnapshot(page).catch(() => null);
      const afterMenu = await readLootMenu(page, target.id);
      const takeOption = afterMenu?.modelOption ?? null;
      const takeReady = Boolean(afterMenu?.modelReady
        && afterMenu.options?.length === 1
        && takeOption?.text === "拿取"
        && takeOption?.id === "take"
        && takeOption?.blocked == null
        && !takeOption?.missingTool);
      const brokenState = Boolean(afterTarget
        && afterTarget.broken === true
        && afterTarget.unlocked === true
        && afterTarget.looted === false
        && afterTarget.displayLeft === steps
        && afterTarget.stepLeft === steps
        && afterTarget.stepMax === steps);
      result.broken = {
        waited: brokenWait.ok,
        target: afterTarget,
        glass: glassAfter,
        menu: { modelReady: afterMenu?.modelReady, modelTitle: afterMenu?.modelTitle, domTitle: afterMenu?.domTitle, options: afterMenu?.options ?? [], takeReady },
        alarm: alarmAfter ? { wanted: alarmAfter.run?.wanted ?? null, sources: alarmAfter.sources ?? [] } : null,
      };
      await shotEvidence(page, testInfo, result, "ROW-164-broken.png");
      await shotEvidence(page, testInfo, result, "ROW-164-glass.png");
      addStep(testInfo, result, "S1 砸开后目标状态与破损玻璃", brokenState && glassAfter?.has ? "broken" : "unexpected-state", result.broken);
      expect(brokenState, `真实 E 后展柜应 broken=true/unlocked=true/looted=false 且 displayLeft=stepLeft=stepMax=${steps}（got=${JSON.stringify(afterTarget)}）`).toBe(true); // A2
      expect(Boolean(glassAfter?.valid && glassAfter.has), `目标玻璃应进入 brokenGlass（glass=${target.glass} got=${JSON.stringify(glassAfter)}）`).toBe(true); // A3
      expect(takeReady, `破玻后菜单应出现唯一可用「拿取」（model=${JSON.stringify(afterMenu?.options ?? null)}）`).toBe(true); // A4
    } finally {
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});