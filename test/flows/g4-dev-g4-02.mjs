/**
 * g4-dev-g4-02：ROW-292（RN-1127-0438/0439/0476）地块租用边界能力。
 * 复用 g4-dev-g4-01 的据点/地块读取与 rent 面板交互；本模块增加：缺契构造（GM removeItem 记录）、
 * base.rent 尝试回执、无主/已租/满州三类阻挡核对所需世界状态摘要。
 * 产品口径：core/systems/base/sharedSettlement.ts:36-112（sharedRentOffer 错误「据点尚无主人」「地块已有租户」
 * 「州服地块已满」；rentSharedPlot 校验 plotsign 6m/deed 扣除）；core/systems/deeds.ts（地块契等级与扣减）。
 */
import { gmRemoveItem } from "./gm.mjs";
import { pollUntil } from "./poll.mjs";
import {
  readEstates, readRentPanel, openRentPanel, closeEstatePanels, enterScene,
} from "./g4-dev-g4-01.mjs";

export { readEstates, readRentPanel, openRentPanel, closeEstatePanels, enterScene };

/** 移除背包中指定等级的全部地块契（用于构造「无满足条件地块契」；GM 仅 setup，记录 summary.gm）。 */
export async function removePlotDeeds(page, level, { summary = null } = {}) {
  const before = await readEstates(page);
  const itemId = `deed_plot_${level}`;
  const count = before?.deedPlots?.[level] ?? 0;
  if (!count) return { ok: true, removed: 0, before, after: before };
  const rm = await gmRemoveItem(page, { itemId, count }, { retries: 2, retryMs: 700 }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const waited = await pollUntil(
    () => readEstates(page),
    (e) => Boolean(e && (e.deedPlots?.[level] ?? 0) === 0),
    { timeoutMs: 3_000, pollMs: 150, label: `rent:remove-deeds:${level}` },
  );
  const after = waited.value ?? await readEstates(page);
  if (summary) summary.cleanup = { ...(summary.cleanup ?? {}), removedPlotDeeds: { itemId, count, ok: rm?.ok === true } };
  return { ok: waited.ok, removed: count, rm, before, after };
}

/** 尝试通过产品命令 base.rent（payment=deed/cash）租地，读取回执与状态不变性。 */
export async function attemptRentCommand(page, plotId, payment = "deed") {
  const before = await readEstates(page);
  const res = await page.evaluate(({ plot, pay }) => {
    try {
      const g = window.__game?.link?.g ?? window.__game;
      const ret = g?.act("base.rent", { plot, payment: pay });
      return { ok: ret === null || ret === undefined, ret: ret ?? null };
    } catch (e) {
      return { ok: false, ret: null, error: String(e?.message ?? e) };
    }
  }, { plot: plotId, pay: payment }).catch((e) => ({ ok: false, ret: null, error: String(e?.message ?? e) }));
  const after = await readEstates(page);
  return { ...res, before, after };
}

/** 汇总 blocker 场景：无主据点/已有租户/已满（只读状态）。 */
export function blockerSummary(estates) {
  if (!estates) return null;
  const unowned = estates.settlements.filter((s) => !s.owner);
  const occupied = [];
  for (const s of estates.settlements) {
    for (const pl of s.plots) {
      if (pl.tenant || pl.claimName) occupied.push({ settlementId: s.id, plotId: pl.id, tenant: pl.tenant, claimName: pl.claimName });
    }
  }
  return {
    unownedCount: unowned.length,
    unownedSample: unowned[0] ? { id: unowned[0].id, name: unowned[0].name, level: unowned[0].level } : null,
    occupiedCount: occupied.length,
    occupiedSample: occupied.find((o) => o.tenant !== "player" && o.claimName !== "player") ?? occupied[0] ?? null,
    occupiedPlots: estates.occupiedPlots,
    totalPlots: estates.totalPlots,
  };
}

/** 把租地失败前后的地块/契据/现金状态整理为差异数组（空=未误扣/未取得）。 */
export function rentUnchangedMismatches(before, after, plotId) {
  const out = [];
  if (!before || !after) return ["estates-unreadable"];
  const plotBefore = before.settlements.flatMap((s) => s.plots).find((p) => p.id === plotId) ?? null;
  const plotAfter = after.settlements.flatMap((s) => s.plots).find((p) => p.id === plotId) ?? null;
  if ((plotBefore?.tenant ?? null) !== (plotAfter?.tenant ?? null)) out.push(`tenant:${plotBefore?.tenant ?? "null"}->${plotAfter?.tenant ?? "null"}`);
  if ((plotBefore?.claimName ?? null) !== (plotAfter?.claimName ?? null)) out.push(`claim:${plotBefore?.claimName ?? "null"}->${plotAfter?.claimName ?? "null"}`);
  if (before.playerPlotId !== after.playerPlotId) out.push(`playerPlot:${before.playerPlotId}->${after.playerPlotId}`);
  for (const lv of [1, 2, 3]) {
    if ((before.deedPlots?.[lv] ?? 0) !== (after.deedPlots?.[lv] ?? 0)) out.push(`deed_plot_${lv}:${before.deedPlots?.[lv]}->${after.deedPlots?.[lv]}`);
  }
  if (before.cash !== after.cash) out.push(`cash:${before.cash}->${after.cash}`);
  if (before.deposit !== after.deposit) out.push(`deposit:${before.deposit}->${after.deposit}`);
  return out;
}
