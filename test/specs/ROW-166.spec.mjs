/**
 * ROW-166｜RN-1127-0143｜同类散件连续拾取3件。
 * S0：initSecurityCase(roam/迈阿密) → 枚举静态候选 Studio city_scatter（静态 data.reward 可能只是占位/过期，不能据此判定同 reward），按静态 reward 预分组；
 *     对候选逐个合法站位后读取 live target.data.reward 与菜单预览标题，按运行时 reward/标题重新分组（要求菜单 visible 且对应目标自身、唯一可用「拿取」），选 3 件彼此间隔 >=1.2m 的同奖励散件。
 * S1：记录初始背包计数（初始件数 + 目标 reward 计数）；逐件真实 E 拾取，轮询目标 hidden=true/looted=true 与背包差量。
 * 硬判据：①3 个不同散件预览名一致为具体物品名；②每次恰好新增 1 份（普通物品 count +1 / 现金路径 cashDelta=200），无额外奖励；
 *        ③3 件全部 hidden/looted，最终数量 = 初始值 + 3（普通物品每步计数 +1/+2/+3；现金组每步 +200，最终 +600）。
 * 源码口径：Studio city_scatter 为 scatter_pickup（durationSec=0 / steps=1）；rollStudioScatterReward 优先 data.reward；
 *          客户端菜单标题依赖 planScatter 下发的 data.reward，无 reward 时占位名不满足。
 * Skip：无长度 >=3 的同 reward 新鲜散件组 / 组内任一目标站位菜单未就绪 / 普通物品背包无空格 / oracle-invalid。
 * 证据：ROW-166-group-preview.png、ROW-166-pick-1.png、ROW-166-pick-2.png、ROW-166-pick-3.png、ROW-166-cleanup.png、result.json。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, finalizeSecurityCase, initSecurityCase, saveResult, shotEvidence,
} from "../flows/security-case.mjs";
import {
  findStudioScatter, inventoryDelta, inventorySnapshot, pressInteractE, prepareCityLootStand,
  readCityLootTarget, resolveRewardName, waitState,
} from "../flows/loot-interact.mjs";

const ROW_ID = "ROW-166";

function singleRewardDelta(delta, reward) {
  if (!delta || delta.removedIds?.length) return false;
  if (reward === "cash_1") return delta.cashDelta === 200 && delta.addedIds?.length === 0 && delta.rewardUnits === 1;
  return delta.cashDelta === 0 && delta.countDeltas?.[reward] === 1 && delta.addedIds?.length === 1 && delta.rewardUnits === 1;
}

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-166 同类散件连续拾取3件", () => {
  test("同类散件逐件拾取 3 次且每次恰好 +1", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, cleanup: null, picks: [] };
    saveResult(testInfo, result);
    let identityBefore = null;
    try {
      const init = await initSecurityCase(page, { test, testInfo, rowId: ROW_ID });
      identityBefore = init.identityBefore;
      result.setup = init.setup;
      const foundWait = await waitState(
        page,
        (p) => findStudioScatter(p, { excludeCash: false, limit: 1 }),
        (found) => Boolean(found?.all?.length),
        { timeoutMs: 10_000, pollMs: 250 },
      );
      const found = foundWait.state;
      if (!found?.all?.length) throw new Error( "data-precondition: 无带有效运行时 reward 的新鲜 Studio 散件");

      const groups = new Map();
      for (const target of found.all) {
        if (!target.reward) continue;
        if (!groups.has(target.reward)) groups.set(target.reward, []);
        groups.get(target.reward).push(target);
      }
      const candidates = [...groups.values()].filter((group) => group.length >= 3);
      if (!candidates.length) throw new Error( "data-precondition: 无 >=3 件同 reward 的新鲜 Studio 散件组（不 GM 造物）");

      let chosen = null;
      let preparedGroup = null;
      let skipDetail = "no-preview-ready-target";
      for (const group of candidates) {
        const attempts = [];
        const byRuntime = new Map();
        let picked = null;
        for (const target of group.slice(0, 18)) {
          const prepared = await prepareCityLootStand(page, target, { distance: 1.2 });
          const menu = prepared.menu;
          const option = menu?.modelOption ?? null;
          const live = await readCityLootTarget(page, target.id);
          const runtimeReward = live?.reward ?? null;
          const runtimeName = resolveRewardName(runtimeReward) ?? menu?.modelTitle ?? null;
          const previewReady = Boolean(prepared.ok
            && live && live.hidden !== true && live.looted !== true
            && menu?.modelReady && menu?.visible
            && runtimeName
            && menu.modelTitle === runtimeName
            && menu.domTitle === runtimeName
            && menu.options?.length === 1
            && option?.text === "拿取"
            && option?.blocked == null
            && !option?.missingTool);
          attempts.push({ target, prepared, previewReady, menuTitle: menu?.modelTitle ?? "", domTitle: menu?.domTitle ?? "", runtimeReward, runtimeName });
          if (!previewReady) { skipDetail = `${target.id}:${prepared.reason ?? "mismatch"}:${menu?.modelTitle ?? "-"}/${runtimeName ?? "-"}`; continue; }
          const list = byRuntime.get(runtimeName) ?? [];
          const farEnough = list.every((entry) => Math.hypot((entry.x ?? 0) - (target.x ?? 0), (entry.z ?? 0) - (target.z ?? 0)) >= 1.2);
          if (!farEnough) continue;
          list.push({ ...target, reward: runtimeReward, rewardName: runtimeName });
          byRuntime.set(runtimeName, list);
          if (list.length >= 3) {
            picked = list.slice(0, 3);
            preparedGroup = picked.map((pickedTarget) => attempts.find((entry) => entry.target.id === pickedTarget.id));
            break;
          }
        }
        if (picked) { chosen = picked; break; }
      }
      if (!chosen || !preparedGroup) throw new Error( `data-precondition: 同 reward 散件组存在但预览菜单未就绪（${skipDetail}）`);
      const reward = chosen[0].reward;
      const rewardName = chosen[0].rewardName;

      const before = await inventorySnapshot(page);
      if (!before) throw new Error( "data-precondition: 背包 oracle 不可用");
      if (reward !== "cash_1" && before.freeSlots < 3) throw new Error( `data-precondition: 背包空格不足（freeSlots=${before.freeSlots} < 3）`);
      if (reward === "cash_1" && Number(before.cash ?? 0) + 600 > 999_999) throw new Error( "data-precondition: 现金接近上限无法验证 +200×3");
      const initialCount = reward === "cash_1" ? Number(before.cash ?? 0) : Number(before.counts?.[reward] ?? 0);
      result.group = {
        reward,
        rewardName,
        ids: chosen.map((t) => t.id),
        candidates: candidates.slice(0, 5).map((g) => ({ reward: g[0].reward, rewardName: resolveRewardName(g[0].reward) ?? g[0].reward, count: g.length })),
        previews: preparedGroup.map((entry) => ({ id: entry.target.id, modelTitle: entry.menuTitle, domTitle: entry.domTitle, previewReady: entry.previewReady })),
      };
      result.initial = { count: initialCount, cash: before.cash, counts: before.counts, freeSlots: before.freeSlots };
      await shotEvidence(page, testInfo, result, "ROW-166-group-preview.png");
      const previewsConsistent = preparedGroup.every((entry) => entry.previewReady && entry.menuTitle === rewardName && entry.domTitle === rewardName);
      addStep(testInfo, result, "S0 同类散件组与预览一致性", previewsConsistent ? "ready" : "menu-mismatch", result.group);
      expect(previewsConsistent, `3 件同类散件预览应一致显示「${rewardName}」且拿取可用（previews=${JSON.stringify(result.group.previews)}）`).toBe(true); // A1

      for (let i = 0; i < chosen.length; i += 1) {
        const target = chosen[i];
        const reprepared = await prepareCityLootStand(page, target, { distance: 1.2 });
        if (!reprepared.ok) throw new Error( `data-precondition: 第 ${i + 1} 件散件重新站位失败（${reprepared.reason}）`);
        const prepared = reprepared;
        const menu = prepared.menu;
        const option = menu?.modelOption ?? null;
        const currentPreview = Boolean(menu?.modelReady && menu?.visible
          && menu.modelTitle === rewardName
          && option?.text === "拿取"
          && option?.blocked == null
          && !option?.missingTool);
        if (!currentPreview) throw new Error( `data-precondition: 第 ${i + 1} 件散件预览菜单在消费时未就绪`);
        const beforeSnap = await inventorySnapshot(page);
        const beforeTarget = await readCityLootTarget(page, target.id);
        if (!beforeSnap || !beforeTarget) throw new Error( "data-precondition: 背包或目标 oracle 不可用");
        await pressInteractE(page, { reason: `${ROW_ID}-pick-${i + 1}`, testInfo });
        const settled = await waitState(
          page,
          async (p) => ({
            target: await readCityLootTarget(p, target.id),
            inv: await inventorySnapshot(p),
          }),
          (state) => {
            if (!state?.target || !state.inv) return false;
            const picked = state.target.hidden === true || state.target.looted === true;
            if (!picked) return false;
            const delta = inventoryDelta(beforeSnap, state.inv);
            return singleRewardDelta(delta, reward);
          },
          { timeoutMs: 6_000, pollMs: 100 },
        );
        const afterTarget = settled.state?.target ?? await readCityLootTarget(page, target.id);
        const afterSnap = settled.state?.inv ?? await inventorySnapshot(page);
        const delta = inventoryDelta(beforeSnap, afterSnap);
        const afterCount = reward === "cash_1" ? Number(afterSnap?.cash ?? 0) : Number(afterSnap?.counts?.[reward] ?? 0);
        const expectedCount = reward === "cash_1" ? initialCount + (i + 1) * 200 : initialCount + i + 1;
        const pickOk = Boolean(afterTarget && (afterTarget.hidden === true || afterTarget.looted === true)
          && singleRewardDelta(delta, reward) && afterCount === expectedCount);
        const pickRecord = {
          index: i + 1,
          targetId: target.id,
          previewTitle: menu?.modelTitle ?? "",
          afterTarget: { hidden: afterTarget?.hidden ?? null, looted: afterTarget?.looted ?? null },
          beforeCount: reward === "cash_1" ? initialCount + i * 200 : initialCount + i,
          afterCount,
          expectedCount,
          delta,
          pickOk,
        };
        result.picks.push(pickRecord);
        await shotEvidence(page, testInfo, result, `ROW-166-pick-${i + 1}.png`);
        addStep(testInfo, result, `S1 第 ${i + 1} 件同类散件拾取`, pickOk ? "settled-one" : "unexpected", pickRecord);
        expect(pickOk, `第 ${i + 1} 件应恰好新增 1 份「${rewardName}」并隐藏/已拾取（count=${pickRecord.beforeCount}->${afterCount} delta=${JSON.stringify(delta)} target=${JSON.stringify(afterTarget)}）`).toBe(true); // A2
      }

      const finalInv = await inventorySnapshot(page);
      const finalCount = reward === "cash_1" ? Number(finalInv?.cash ?? 0) : Number(finalInv?.counts?.[reward] ?? 0);
      const finalTargets = await Promise.all(chosen.map((target) => readCityLootTarget(page, target.id)));
      const allConsumed = finalTargets.every((t) => t && (t.hidden === true || t.looted === true));
      const allPreviewsSame = preparedGroup.every((entry) => entry.menuTitle === rewardName && entry.domTitle === rewardName);
      const expectedFinal = reward === "cash_1" ? initialCount + 3 * 200 : initialCount + 3;
      result.final = {
        reward, rewardName, initialCount, finalCount, expectedFinal,
        allConsumed, allPreviewsSame,
        finalTargets: finalTargets.map((t) => ({ id: t?.id ?? null, hidden: t?.hidden ?? null, looted: t?.looted ?? null })),
      };
      await shotEvidence(page, testInfo, result, "ROW-166-final.png");
      addStep(testInfo, result, "S2 3 件同类散件最终结果", allConsumed && finalCount === expectedFinal && allPreviewsSame ? "complete" : "unexpected", result.final);
      expect(Boolean(allConsumed && finalCount === expectedFinal && allPreviewsSame),
        `3 件同类散件应全部拾取且最终数量=初始+${reward === "cash_1" ? "600" : "3"}（initial=${initialCount} final=${finalCount} expected=${expectedFinal} consumed=${allConsumed} previewsSame=${allPreviewsSame}）`).toBe(true); // A3
    } finally {
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});
