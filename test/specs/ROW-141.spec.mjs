/**
 * ROW-141｜RN-1127-0131 / A04-P｜pending 阶段再次搜索的倒计时数量。
 * S0: 同店至少 2 个新鲜容器；首次真实搜索建立目标组 pending，并确认 alarmSources.pending>=1。
 * S1: 动作前读取同组 pending/ringing/HUD 条数；对第二柜执行真实搜索；动作后再次读取。
 * 记录合同：第二搜索完成、动作前 pending>=1、前后来源可读；实际数量与阶段转换写 result，不强求新建/不新建。
 * Z: finally 停采样、关闭 UI、恢复身份。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, closeSearchUi, finalizeSecurityCase, findSecurityStore, initSecurityCase, prepareGroupAlarmViaSearch,
  readGroupCounts, runSecuritySearch, saveResult, shotEvidence, summarizeSearch,
} from "../flows/security-case.mjs";

const ROW_ID = "ROW-141";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-141 pending 阶段再次搜索的倒计时数量", () => {
  test("pending 期间真实搜索第二柜并记录同组倒计时", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, cleanup: null };
    saveResult(testInfo, result);
    let identityBefore = null;
    let observerActive = false;
    try {
      const init = await initSecurityCase(page, { test, testInfo, rowId: ROW_ID });
      identityBefore = init.identityBefore;
      result.setup = init.setup;
      const store = await findSecurityStore(page, { minContainers: 2, requireCamera: true });
      if (!store) throw new Error( "data-precondition: 无启用电箱+同店摄像头+至少 2 个新鲜容器的商店");
      const alarmIds = [store.panel.alarmId, store.panel.zone].filter(Boolean);
      result.store = { panelId: store.panel.id, root: store.panelRoot, alarmIds, containers: store.containers.map((c) => c.id) };
      const primed = await prepareGroupAlarmViaSearch(page, store, { testInfo, rowId: ROW_ID });
      observerActive = primed.started?.ok === true;
      result.primed = { ok: primed.ok, reason: primed.reason ?? null, containerId: primed.containerId ?? null, cameraId: primed.cameraId ?? null, waitedMs: primed.waitedMs ?? null };
      if (!primed.ok) throw new Error( `data-precondition: 首次搜索未建立目标组报警（${primed.reason}）`);
      if (primed.search?.ok !== true) throw new Error( `data-precondition: 首次搜索未完成（${primed.search?.reason}）`);
      const beforeWait = await waitPending(page, alarmIds, store.zones, 5_000);
      if (!beforeWait.ok) throw new Error( "data-precondition: 动作前目标组未处于 pending 阶段");
      const before = await readGroupCounts(page, alarmIds, store.zones);
      result.before = { pending: before.pending, ringing: before.ringing, total: before.total, hudBars: before.hudBars, alarmPendingSec: before.snapshot?.run?.alarmPending ?? null, sources: before.sources };
      await shotEvidence(page, testInfo, result, "ROW-141-pending-count-before.png");
      addStep(testInfo, result, "S0 首次搜索与 pending 基线", "ready", result.before);

      const second = store.containers.find((c) => c.id !== primed.containerId) ?? null;
      if (!second) throw new Error( "data-precondition: 缺少与首次搜索不同的第二个新鲜容器");
      const search = await runSecuritySearch(page, second, { reason: `${ROW_ID}-second-search`, testInfo });
      const summary = summarizeSearch(search);
      result.secondContainerId = second.id;
      result.search = summary;
      const after = await readGroupCounts(page, alarmIds, store.zones);
      result.after = { pending: after.pending, ringing: after.ringing, total: after.total, hudBars: after.hudBars, alarmPendingSec: after.snapshot?.run?.alarmPending ?? null, sources: after.sources };
      await closeSearchUi(page);
      await shotEvidence(page, testInfo, result, "ROW-141-pending-count-after.png");
      addStep(testInfo, result, "S1 第二柜搜索后同组计数", summary.ok ? "observed" : "failed", { search: summary, after: result.after });

      expect(result.before.pending, "动作前目标组应处于 pending").toBeGreaterThanOrEqual(1); // A1
      expect(summary.ok, `第二柜真实搜索应完成（${summary.reason ?? "incomplete"}）`).toBe(true); // A2
      expect(before.snapshot?.run != null && after.snapshot?.run != null, "动作前后应可读取权威 run 来源").toBe(true); // A3
      expect(after.total, "动作后目标组来源计数应可读").toBeGreaterThanOrEqual(0); // A4
    } finally {
      if (observerActive) await closeSearchUi(page).catch(() => false);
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