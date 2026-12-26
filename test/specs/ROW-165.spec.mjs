/**
 * ROW-165｜RN-1127-0142｜砸展柜后逐件拿取。
 * S0：initSecurityCase(roam/迈阿密) → 新鲜 Studio break_glass 展柜（带 data.glass）→ 合法站位 → 菜单唯一可用「砸开」。
 * S1：真实 E 砸开（actionSec=0 无读条），轮询 broken=true / displayLeft=stepLeft=stepMax=steps（3）/ looted=false；
 *     确认破损玻璃写入；检查背包空格 >= steps，避免中途满包误判。
 * S2：循环 steps 次：读当前「拿取」option 可用 → 记录背包 before → 真实 E → 轮询 displayLeft/stepLeft 各减 1；
 *     每次仅结算 1 份奖励：普通物品按 reward 精确 +1，或现金路径 LOOSE_CASH(200) 计 1 份（源码兼容）。
 * S3：全部拿完后断言 displayLeft=0 / stepLeft=0 / looted=true；回读菜单为不可用（blocked=空）且第 4 次 E 不启动 collect、
 *     背包与现金不再变化（不重复结算）。
 * 源码口径：Studio 展柜为 multi_step_direct（3 步×1.5s，action.kind=collect），不生成 _item_N 散件；
 *          每步 rollDisplayReward 可能为普通物品或 LOOSE_CASH(200)；破玻可能触发警报/犯罪分，只记录不清理。
 * Skip：无新鲜展柜 / 无站位 / 菜单未就绪 / 背包空格不足 / oracle-invalid。
 * 证据：ROW-165-break-menu.png、ROW-165-broken.png、ROW-165-step-1.png、ROW-165-step-2.png、ROW-165-step-3.png、
 *       ROW-165-empty.png、ROW-165-repeat.png、ROW-165-cleanup.png、result.json。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, finalizeSecurityCase, initSecurityCase, saveResult, shotEvidence,
} from "../flows/security-case.mjs";
import {
  blueprintName, displayStepsOf, findStudioDisplay, inventoryDelta, inventorySnapshot, menuUnavailable,
  pressInteractE, prepareCityLootStand, readCityLootTarget, readLootMenu, waitForAction, waitState,
} from "../flows/loot-interact.mjs";

const ROW_ID = "ROW-165";

function validSingleRewardDelta(delta) {
  if (!delta || delta.removedIds?.length) return false;
  if (delta.cashDelta === 200 && delta.addedIds?.length === 0 && delta.rewardUnits === 1) return true;
  if (delta.cashDelta === 0 && delta.addedIds?.length === 1 && delta.addedUnits === 1 && delta.rewardUnits === 1) return true;
  return false;
}

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-165 砸展柜后逐件拿取", () => {
  test("展柜逐件拿取每步恰结算 1 份且拿空后不重复", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, cleanup: null, pickSteps: [] };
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
      if (!candidates.length) throw new Error( "data-precondition: 新鲜 Studio 展柜均无 data.glass");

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
      const breakMenu = prepared.menu;
      const breakOption = breakMenu?.modelOption ?? null;
      const breakMenuReady = Boolean(breakMenu?.modelReady
        && breakMenu.modelTitle === expectedTitle
        && breakMenu.options?.length === 1
        && breakOption?.text === "砸开"
        && breakOption?.id === "break"
        && breakOption?.blocked == null
        && !breakOption?.missingTool);
      result.target = { id: target.id, label: target.label, blueprintId: target.blueprintId, glass: target.glass, steps, stepsInfo };
      result.breakMenu = { modelTitle: breakMenu?.modelTitle, domTitle: breakMenu?.domTitle, options: breakMenu?.options ?? [], breakMenuReady };
      await shotEvidence(page, testInfo, result, "ROW-165-break-menu.png");
      addStep(testInfo, result, "S0 展柜与砸开菜单就绪", breakMenuReady ? "ready" : "menu-not-ready", result.breakMenu);
      expect(breakMenuReady, `展柜菜单应为唯一可用「砸开」（model=${JSON.stringify(breakMenu?.options ?? null)}）`).toBe(true); // A1

      const invBeforeBreak = await inventorySnapshot(page);
      if (!invBeforeBreak) throw new Error( "data-precondition: 背包 oracle 不可用");
      if (invBeforeBreak.freeSlots < steps) throw new Error( `data-precondition: 背包空格不足（freeSlots=${invBeforeBreak.freeSlots} < steps=${steps}）`);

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
      const brokenState = brokenWait.state ?? await readCityLootTarget(page, target.id);
      result.broken = { waited: brokenWait.ok, target: brokenState };
      await shotEvidence(page, testInfo, result, "ROW-165-broken.png");
      addStep(testInfo, result, "S1 展柜砸开状态", brokenWait.ok ? "broken" : "unexpected-state", result.broken);
      const brokenOk = Boolean(brokenState && brokenState.broken === true && brokenState.unlocked === true && brokenState.looted === false && brokenState.displayLeft === steps && brokenState.stepLeft === steps && brokenState.stepMax === steps);
      expect(brokenOk, `真实 E 后展柜应进入 ${steps} 步可拿取态（got=${JSON.stringify(brokenState)}）`).toBe(true); // A2

      for (let stepIndex = 0; stepIndex < steps; stepIndex += 1) {
        const expectedBefore = steps - stepIndex;
        const expectedAfter = expectedBefore - 1;
        const menuWait = await waitState(
          page,
          (p) => readLootMenu(p, target.id),
          (menu) => Boolean(menu?.modelReady
            && menu.options?.length === 1
            && menu.modelOption?.text === "拿取"
            && menu.modelOption?.id === "take"
            && menu.modelOption?.blocked == null
            && !menu.modelOption?.missingTool),
          { timeoutMs: 4_000, pollMs: 100 },
        );
        const stepMenu = menuWait.state ?? await readLootMenu(page, target.id);
        if (!menuWait.ok) throw new Error( `data-precondition: 第 ${stepIndex + 1} 步「拿取」菜单未就绪（${JSON.stringify(stepMenu?.options ?? null)}）`);
        const before = await inventorySnapshot(page);
        const beforeTarget = await readCityLootTarget(page, target.id);
        if (!before || !beforeTarget) throw new Error( "data-precondition: 背包或目标 oracle 不可用");
        const pressed = await pressInteractE(page, { reason: `${ROW_ID}-take-${stepIndex + 1}`, testInfo });
        result.pickSteps.push({ index: stepIndex + 1, guardOk: pressed?.guard?.ok !== false, beforeLeft: beforeTarget.displayLeft });
        if (stepIndex === steps - 1) {
          await waitForAction(page, (action) => action?.kind === "collect", { timeoutMs: 1_500, pollMs: 50 }).catch(() => null);
        }
        const stepSettled = await waitState(
          page,
          async (p) => ({
            target: await readCityLootTarget(p, target.id),
            inv: await inventorySnapshot(p),
          }),
          (state) => {
            if (!state?.target || !state.inv) return false;
            const targetOk = state.target.displayLeft === expectedAfter
              && state.target.stepLeft === expectedAfter
              && (stepIndex < steps - 1 ? state.target.looted === false : state.target.looted === true);
            return targetOk && validSingleRewardDelta(inventoryDelta(before, state.inv));
          },
          { timeoutMs: 8_000, pollMs: 100 },
        );
        const afterTarget = stepSettled.state?.target ?? await readCityLootTarget(page, target.id);
        const after = stepSettled.state?.inv ?? await inventorySnapshot(page);
        const delta = inventoryDelta(before, after);
        const singleReward = validSingleRewardDelta(delta);
        const stepRecord = {
          index: stepIndex + 1,
          settled: stepSettled.ok,
          beforeLeft: expectedBefore,
          afterTarget: { displayLeft: afterTarget?.displayLeft ?? null, stepLeft: afterTarget?.stepLeft ?? null, looted: afterTarget?.looted ?? null },
          delta,
          singleReward,
          rewardVia: delta?.cashDelta === 200 ? "cash_200" : (delta?.addedIds?.[0] ?? null),
        };
        result.pickSteps.push(stepRecord);
        await shotEvidence(page, testInfo, result, `ROW-165-step-${stepIndex + 1}.png`);
        addStep(testInfo, result, `S2 第 ${stepIndex + 1} 步逐件拿取`, singleReward ? "settled-one" : "unexpected-delta", stepRecord);
        const stepOk = Boolean(afterTarget && afterTarget.displayLeft === expectedAfter && afterTarget.stepLeft === expectedAfter && (stepIndex < steps - 1 ? afterTarget.looted === false : afterTarget.looted === true) && singleReward);
        expect(stepOk, `第 ${stepIndex + 1} 步应只结算 1 份并令 displayLeft/stepLeft=${expectedAfter}（got target=${JSON.stringify(afterTarget)} delta=${JSON.stringify(delta)}）`).toBe(true); // A3
      }

      const emptyWait = await waitState(
        page,
        (p) => readLootMenu(p, target.id),
        (menu) => Boolean(menu?.modelReady && menuUnavailable(menu)),
        { timeoutMs: 4_000, pollMs: 100 },
      );
      const emptyMenu = emptyWait.state ?? await readLootMenu(page, target.id);
      const targetEmpty = await readCityLootTarget(page, target.id);
      const invAfterThird = await inventorySnapshot(page);
      result.afterAll = {
        target: targetEmpty,
        menu: { modelReady: emptyMenu?.modelReady, modelTitle: emptyMenu?.modelTitle, domTitle: emptyMenu?.domTitle, options: emptyMenu?.options ?? [], unavailable: menuUnavailable(emptyMenu) },
        inv: invAfterThird ? { counts: invAfterThird.counts, cash: invAfterThird.cash, itemCount: invAfterThird.itemCount } : null,
      };
      await shotEvidence(page, testInfo, result, "ROW-165-empty.png");
      addStep(testInfo, result, "S3 拿空后的目标与菜单", emptyWait.ok ? "empty" : "unexpected-menu", result.afterAll);
      const emptyOk = Boolean(targetEmpty && targetEmpty.displayLeft === 0 && targetEmpty.stepLeft === 0 && targetEmpty.looted === true && emptyWait.ok);
      expect(emptyOk, `全部拿完后应 displayLeft=0/stepLeft=0/looted=true 且菜单不可用（got target=${JSON.stringify(targetEmpty)} menu=${JSON.stringify(emptyMenu?.options ?? null)}）`).toBe(true); // A4

      await pressInteractE(page, { reason: `${ROW_ID}-repeat-E`, testInfo });
      const repeatCollect = await waitForAction(page, (action) => action?.kind === "collect", { timeoutMs: 1_100, pollMs: 60 });
      const invAfterRepeat = await inventorySnapshot(page);
      const repeatDelta = inventoryDelta(invAfterThird, invAfterRepeat);
      const repeatNoSideEffect = Boolean(!repeatCollect.ok
        && repeatDelta
        && repeatDelta.addedIds?.length === 0
        && repeatDelta.removedIds?.length === 0
        && repeatDelta.cashDelta === 0
        && repeatDelta.rewardUnits === 0);
      result.repeat = { startedCollect: repeatCollect.ok, delta: repeatDelta, repeatNoSideEffect };
      await shotEvidence(page, testInfo, result, "ROW-165-repeat.png");
      addStep(testInfo, result, "S3 空柜再次 E 不重复结算", repeatNoSideEffect ? "ignored" : "unexpected-settlement", result.repeat);
      expect(repeatNoSideEffect, `空柜第 ${steps + 1} 次 E 不得启动 collect 或重复结算（started=${repeatCollect.ok} delta=${JSON.stringify(repeatDelta)}）`).toBe(true); // A5
    } finally {
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});