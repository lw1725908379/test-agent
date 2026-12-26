/**
 * ROW-163｜RN-1127-0140｜散件拾取预览与实得一致。
 * S0：initSecurityCase(roam/迈阿密) → 枚举新鲜 Studio city_scatter，要求运行时 data.reward 有效（现金 LOOSE_CASH 200 视为 1 份）；
 *     计算 1.0–1.6m 合法站位 → tpToPoint 强校验落点 → faceWithPrompt → readInReach → 读菜单模型。
 * S1：只读核对世界菜单标题=resolveRewardName(reward)（具体物品名，非占位名）且 DOM 标题一致；
 *     唯一可用「拿取」option（id=use、blocked=null、missingTool=null）。
 * S2：真实按下 E（Studio 散件通常 dur=0，不等待动作条）；轮询目标 hidden=true / looted=true 与背包实得。
 * 硬判据：①预览标题为具体物品名且与 reward 字典一致；②拾取完成；③背包新增物品与预览一致（普通物品 +1；现金路径 LOOSE_CASH 200 视为 1 份）。
 * 源码口径：Studio city_scatter（scatter_pickup）默认 durationSec=0 / steps=1；rollStudioScatterReward 优先采用 data.reward；
 *          title 取 ITEMS[reward].name 或 LOOSE_CASH.label；无 reward 时回退蓝图占位名不作为通过。
 * Skip：无新鲜有效散件 / 无合法站位 / 菜单未就绪 / 普通物品背包无空位 / oracle-invalid。
 * 证据：ROW-163-menu.png、ROW-163-picked.png、ROW-163-cleanup.png、result.json。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, finalizeSecurityCase, initSecurityCase, saveResult, shotEvidence,
} from "../flows/security-case.mjs";
import {
  findStudioScatter, inventoryDelta, inventorySnapshot, pressInteractE, prepareCityLootStand,
  readCityLootTarget, readRunState, resolveRewardName, waitState,
} from "../flows/loot-interact.mjs";

const ROW_ID = "ROW-163";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-163 散件拾取预览与实得一致", () => {
  test("散件预览显示具体物品名且拾取后背包实得一致", async ({ game }, testInfo) => {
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
        (p) => findStudioScatter(p, { excludeCash: false, limit: 1 }),
        (found) => Boolean(found?.ok && found.all?.length),
        { timeoutMs: 10_000, pollMs: 250 },
      );
      const found = foundWait.state;
      if (!found?.ok || !found.all?.length) throw new Error( "data-precondition: 无带运行时 reward 的新鲜 Studio 散件（data.reward 缺失或无效）");
      const target = found.all[0];
      const rewardName = resolveRewardName(target.reward);
      if (!rewardName) throw new Error( `data-precondition: 目标散件 reward 无对应物品名（reward=${target.reward}）`);

      const before = await inventorySnapshot(page);
      if (!before) throw new Error( "data-precondition: 背包 oracle 不可用");
      if (target.reward !== "cash_1" && before.freeSlots < 1) throw new Error( "data-precondition: 背包无空位");
      const runBefore = await readRunState(page);
      result.target = { id: target.id, label: target.label, reward: target.reward, rewardName, freeSlots: before.freeSlots };
      result.runBefore = runBefore ? { points: runBefore.points, wanted: runBefore.wanted } : null;

      const prepared = await prepareCityLootStand(page, target, { distance: 1.2 });
      result.stand = { ok: prepared.ok, reason: prepared.reason, stand: prepared.stand ?? null, reach: prepared.reach ?? null };
      if (!prepared.ok) {
        throw new Error( `data-precondition: ${prepared.reason?.includes("oracle-invalid") || prepared.reason?.includes("not-in-reach") ? "oracle-invalid" : "input"} 站位/菜单未就绪（${prepared.reason}）`);
      }
      const menu = prepared.menu;
      const option = menu?.modelOption ?? null;
      const previewReady = Boolean(menu?.modelReady
        && menu.modelTitle === rewardName
        && menu.domTitle === rewardName
        && menu.options?.length === 1
        && option?.text === "拿取"
        && option?.blocked == null
        && !option?.missingTool
        && !/占位|^物品$/.test(String(menu.modelTitle ?? "")));
      result.menu = {
        modelTitle: menu?.modelTitle ?? "",
        domTitle: menu?.domTitle ?? "",
        rewardName,
        options: menu?.options ?? [],
        domOptions: menu?.domOptions ?? [],
        previewReady,
      };
      await shotEvidence(page, testInfo, result, "ROW-163-menu.png");
      addStep(testInfo, result, "S0 散件预览菜单就绪", previewReady ? "ready" : "menu-not-ready", result.menu);
      expect(previewReady, `散件预览应显示具体物品名「${rewardName}」且唯一可用「拿取」（model=${JSON.stringify(menu?.options ?? null)} title=${menu?.modelTitle ?? ""} domTitle=${menu?.domTitle ?? ""}）`).toBe(true); // A1

      await pressInteractE(page, { reason: `${ROW_ID}-press-E`, testInfo });
      const settled = await waitState(
        page,
        async (p) => ({
          target: await readCityLootTarget(p, target.id),
          inv: await inventorySnapshot(p),
        }),
        (state) => Boolean(state?.target
          && (state.target.hidden === true || state.target.looted === true)
          && state.inv),
        { timeoutMs: 6_000, pollMs: 100 },
      );
      const afterTarget = settled.state?.target ?? await readCityLootTarget(page, target.id);
      const after = settled.state?.inv ?? await inventorySnapshot(page);
      const delta = inventoryDelta(before, after);
      const rewardGained = Boolean(delta
        && (target.reward === "cash_1"
          ? (delta.cashDelta === 200 && delta.addedIds.length === 0)
          : (delta.countDeltas?.[target.reward] === 1 && delta.rewardUnits === 1 && delta.addedIds.length === 1)));
      result.picked = {
        settled: settled.ok,
        target: afterTarget,
        before: { counts: before.counts, cash: before.cash, itemCount: before.itemCount },
        after: { counts: after?.counts ?? null, cash: after?.cash ?? null, itemCount: after?.itemCount ?? null },
        delta,
        expectedReward: target.reward,
        rewardName,
      };
      await shotEvidence(page, testInfo, result, "ROW-163-picked.png");
      addStep(testInfo, result, "S1 拾取结算与背包差量", rewardGained ? "settled" : "unexpected-delta", result.picked);
      expect(Boolean(afterTarget && (afterTarget.hidden === true || afterTarget.looted === true) && rewardGained),
        `拾取后目标应隐藏/已拾取且背包实得与预览一致（hidden=${afterTarget?.hidden} looted=${afterTarget?.looted} expected=${target.reward} delta=${JSON.stringify(delta)}）`).toBe(true); // A2
    } finally {
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});
