/**
 * ROW-143｜RN-1127-0131 / A05-P｜pending 阶段再次搜索的通缉变化。
 * S0: 同店至少 2 个新鲜容器；首次真实搜索建立目标组报警，确认 pending>=1，并读取真实 wanted 基线。
 * S1: pending 期间真实搜索第二柜，记录动作前后 wanted、HUD、points/level 背景。
 * 记录合同：第二搜索完成、动作前 pending>=1、动作前后 wanted 可读；不强求通缉必升。
 * Z: finally 关闭 UI、恢复身份。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, closeSearchUi, finalizeSecurityCase, findSecurityStore, initSecurityCase, prepareGroupAlarmViaSearch,
  readGroupCounts, runSecuritySearch, saveResult, shotEvidence, summarizeSearch,
} from "../flows/security-case.mjs";

const ROW_ID = "ROW-143";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-143 pending 阶段再次搜索的通缉变化", () => {
  test("pending 期间真实搜索第二柜并记录 wanted 前后值", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, wanted: null, cleanup: null };
    saveResult(testInfo, result);
    let identityBefore = null;
    try {
      const init = await initSecurityCase(page, { test, testInfo, rowId: ROW_ID });
      identityBefore = init.identityBefore;
      result.setup = init.setup;
      const store = await findSecurityStore(page, { minContainers: 2, requireCamera: true });
      if (!store) throw new Error( "data-precondition: 无启用电箱+同店摄像头+至少 2 个新鲜容器的商店");
      const alarmIds = [store.panel.alarmId, store.panel.zone].filter(Boolean);
      result.store = { panelId: store.panel.id, root: store.panelRoot, alarmIds, containers: store.containers.map((c) => c.id) };
      const primed = await prepareGroupAlarmViaSearch(page, store, { testInfo, rowId: ROW_ID });
      result.primed = { ok: primed.ok, reason: primed.reason ?? null, containerId: primed.containerId ?? null, cameraId: primed.cameraId ?? null, waitedMs: primed.waitedMs ?? null };
      if (!primed.ok) throw new Error( `data-precondition: 首次搜索未建立目标组报警（${primed.reason}）`);
      const pending = await waitPending(page, alarmIds, store.zones, 5_000);
      if (!pending.ok) throw new Error( "data-precondition: 动作前目标组未处于 pending 阶段");
      const before = await readGroupCounts(page, alarmIds, store.zones);
      result.wanted = { before: before.wanted, after: null, beforeLevel: before.level, afterLevel: null, beforePoints: before.points, afterPoints: null, beforeChip: before.wantedChip, afterChip: null, beforeUi: before.wantedUi };
      result.before = { pending: before.pending, ringing: before.ringing, total: before.total, hudBars: before.hudBars, sources: before.sources };
      await shotEvidence(page, testInfo, result, "ROW-143-pending-wanted-before.png");
      addStep(testInfo, result, "S0 首次搜索与 wanted 基线", "ready", { pending: before.pending, wanted: before.wanted, level: before.level, points: before.points });

      const second = store.containers.find((c) => c.id !== primed.containerId) ?? null;
      if (!second) throw new Error( "data-precondition: 缺少与首次搜索不同的第二个新鲜容器");
      const search = await runSecuritySearch(page, second, { reason: `${ROW_ID}-second-search`, testInfo });
      const summary = summarizeSearch(search);
      result.secondContainerId = second.id;
      result.search = summary;
      const after = await readGroupCounts(page, alarmIds, store.zones);
      result.wanted = { ...result.wanted, after: after.wanted, afterLevel: after.level, afterPoints: after.points, afterChip: after.wantedChip, afterUi: after.wantedUi };
      result.after = { pending: after.pending, ringing: after.ringing, total: after.total, hudBars: after.hudBars, sources: after.sources };
      await closeSearchUi(page);
      await shotEvidence(page, testInfo, result, "ROW-143-pending-wanted-after.png");
      addStep(testInfo, result, "S1 第二柜搜索后的 wanted", summary.ok ? "observed" : "failed", { search: summary, wanted: result.wanted, after: result.after });

      expect(result.before.pending, "动作前目标组应处于 pending").toBeGreaterThanOrEqual(1); // A1
      expect(summary.ok, `第二柜真实搜索应完成（${summary.reason ?? "incomplete"}）`).toBe(true); // A2
      expect(before.snapshot?.run != null && after.snapshot?.run != null, "动作前后应可读取权威 run/wanted 来源").toBe(true); // A3
      expect(result.wanted.after, "动作后 wanted 应为可读数值").toBeGreaterThanOrEqual(0); // A4
    } finally {
      await closeSearchUi(page).catch(() => false);
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});

async function waitPending(page, alarmIds, zones, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const current = await readGroupCounts(page, alarmIds, zones);
    if (current.pending >= 1) return { ok: true, ms: Date.now() - started, current };
    await page.waitForTimeout(150);
  }
  return { ok: false, ms: Date.now() - started };
}