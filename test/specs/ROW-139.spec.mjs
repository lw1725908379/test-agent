/**
 * ROW-139｜RN-1127-0130 / A02｜巡警在建筑外圈活动。
 * S0: 自然摄像头警报（0 柜），observer 先装，只读记录警员基线。
 * S1: 等待新警员首次进入外圈后继续采样 45s；同一警员 ID 在外圈内持续位姿/动作证据。
 * 硬判据：该警员至少 2 个外圈采样，且活动摘要 active（移动或动作 + 决策/状态）。
 * Z: finally 停采样、恢复身份、收尾图。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, analyzeGroupSamples, finishObservation, finalizeSecurityCase, findSecurityStore, firstActivityOfficer,
  initSecurityCase, planCoveredContainer, prepareContainerStand, readAlarmSnapshot, saveResult, shotEvidence,
  startObservation,
} from "../flows/security-case.mjs";

const ROW_ID = "ROW-139";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-139 巡警在建筑外圈活动", () => {
  test("同一新进警员在外圈有持续活动", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, cleanup: null };
    saveResult(testInfo, result);
    let identityBefore = null;
    try {
      const init = await initSecurityCase(page, { test, testInfo, rowId: ROW_ID });
      identityBefore = init.identityBefore;
      result.setup = init.setup;
      const store = await findSecurityStore(page, { minContainers: 1, requireCamera: true });
      if (!store) throw new Error( "data-precondition: 无启用电箱+同店摄像头+新鲜容器的商店候选");
      result.storeBeforeCover = { panelId: store.panel.id, root: store.panelRoot, containers: store.containers.map((c) => c.id).slice(0, 8), cameras: store.cameras.map((c) => c.id) };
      const covered = await planCoveredContainer(page, store, { indoor: true });
      if (!covered) throw new Error( "data-precondition: 找不到同店摄像头覆盖的合法容器站位");
      const alarmIds = [store.panel.alarmId, store.panel.zone].filter(Boolean);
      result.store = { panelId: store.panel.id, root: store.panelRoot, cameraId: covered.camera.id, containerId: covered.container.id };
      const started = await startObservation(page);
      if (!started.ok) throw new Error( `data-precondition: observer 不可用（${started.reason}）`);
      const prepared = await prepareContainerStand(page, covered.container, { standOverride: covered.stand });
      if (!prepared.ok) throw new Error( `data-precondition: 摄像头覆盖站位未就绪（${prepared.reason}）`);
      const baselineOfficers = started.baseline.officers ?? [];
      const baselineIds = baselineOfficers.map((o) => String(o.id ?? o.botId ?? "")).filter(Boolean);
      result.baseline = { officerIds: baselineIds };
      const alarmWait = await waitForTargetAlarm(page, alarmIds, store.zones, 20_000);
      if (!alarmWait.ok) throw new Error( `data-precondition: 未出现目标组报警（${alarmWait.reason}）`);
      await shotEvidence(page, testInfo, result, "ROW-139-officer-perimeter-start.png");
      addStep(testInfo, result, "S0 自然摄像头报警前置", "ready", { firstPhase: alarmWait.firstPhase, ms: alarmWait.ms });

      const observed = await finishObservation(page, { ms: 45_000, maxGapMs: 1_200, pollMs: 100 });
      result.observation = { ok: observed.ok, complete: observed.complete, count: observed.count, maxGapMs: observed.maxGapMs, windowMs: observed.windowMs };
      if (!observed.ok || !observed.complete) throw new Error( `data-precondition: 观察窗口不完整（${observed.reason ?? observed.maxGapMs}）`);
      const activity = firstActivityOfficer(observed.allSamples, store.rootZone, baselineIds);
      result.entry = activity.entry;
      result.activity = activity.activity;
      await shotEvidence(page, testInfo, result, "ROW-139-officer-perimeter-activity.png");
      addStep(testInfo, result, "S1 同一警员外圈活动", activity.entry ? "observed" : "timeout", { officerId: activity.entry?.id ?? null, inZoneSamples: activity.activity?.inZoneSamples ?? 0, moveDistance: activity.activity?.moveDistance ?? 0, active: activity.activity?.active === true });

      expect(activity.entry?.previouslyOutside === true && activity.entry?.baselineId === false, `目标楼外圈应出现此前在圈外、非基线的新警员（entry=${JSON.stringify(activity.entry)}）`).toBe(true); // A1
      expect(activity.activity?.inZoneSamples ?? 0, "同一警员在外圈内应至少有 2 个采样").toBeGreaterThanOrEqual(2); // A2
      expect(activity.activity?.active === true, `同一警员外圈活动应达到 active（${JSON.stringify(activity.activity)}）`).toBe(true); // A3
      expect(observed.complete, "观察窗口应完整无断档").toBe(true); // A4
    } finally {
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});

async function waitForTargetAlarm(page, alarmIds, zones, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const snap = await readAlarmSnapshot(page);
    const analysis = analyzeGroupSamples([{ sources: snap?.sources ?? [], alarmPending: snap?.run?.alarmPending, alarmVisible: snap?.alarm?.visible, alarmLabel: snap?.alarm?.label, alarmBars: snap?.hudCounts?.alarmBars ?? 0 }], alarmIds, zones);
    if (analysis.anyTargetAlarm) return { ok: true, ms: Date.now() - started, firstPhase: analysis.firstAlarm?.phase ?? null };
    await page.waitForTimeout(150);
  }
  return { ok: false, ms: Date.now() - started, reason: "no-target-alarm" };
}