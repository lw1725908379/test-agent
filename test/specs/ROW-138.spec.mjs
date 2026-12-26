/**
 * ROW-138｜RN-1127-0130 / A01｜巡警进入建筑外圈。
 * S0: init roam + criminal setup；只读定位「启用电箱 + 同店摄像头 + 新鲜容器」商店，安装 observer 并记录警员/外圈基线。
 * S1: 在摄像头覆盖的容器站位保持（不搜索），等待自然摄像头警报与目标组 pending/ringing，继续观察同一楼外圈警员进入。
 * 硬判据：目标楼外圈出现此前在圈外、非基线的新警员进入，且进入后继续采样到位、窗口完整、目标组已报警。
 * Z: finally 停采样、恢复身份、关闭 UI、收尾截图与 result.json。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, analyzeGroupSamples, finishObservation, finalizeSecurityCase, findSecurityStore, firstOfficerEntry,
  initSecurityCase, officerInZone, planCoveredContainer, prepareContainerStand, readAlarmSnapshot, readZoneGraph,
  saveResult, shotEvidence, startObservation, summarizeOfficerArrival,
} from "../flows/security-case.mjs";

const ROW_ID = "ROW-138";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-138 巡警进入建筑外圈", () => {
  test("目标警报后同一警员首次进入建筑外圈", async ({ game }, testInfo) => {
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
      const rootZone = store.rootZone;
      const alarmIds = [store.panel.alarmId, store.panel.zone].filter(Boolean);
      result.store = { panelId: store.panel.id, alarmId: store.panel.alarmId, root: store.panelRoot, rootZone, containers: store.containers.length, cameras: store.cameras.length, cameraId: covered.camera.id, containerId: covered.container.id };
      const started = await startObservation(page);
      if (!started.ok) throw new Error( `data-precondition: observer 不可用（${started.reason}）`);
      const prepared = await prepareContainerStand(page, covered.container, { standOverride: covered.stand });
      if (!prepared.ok) throw new Error( `data-precondition: 摄像头覆盖站位未就绪（${prepared.reason}）`);
      const baseline = started.baseline;
      const baselineOfficers = baseline.officers ?? [];
      result.baseline = {
        alarmPending: baseline.run?.alarmPending ?? 0,
        officerIds: baselineOfficers.map((o) => String(o.id ?? o.botId ?? "")).filter(Boolean),
        inRootBaseline: baselineOfficers.filter((o) => officerInZone(rootZone, o)).map((o) => String(o.id ?? o.botId ?? "")),
        cameraHeat: baseline.cameras?.find((c) => c.id === covered.camera.id)?.heat ?? 0,
      };
      await shotEvidence(page, testInfo, result, "ROW-138-alarm-baseline.png");
      addStep(testInfo, result, "S0 前置：观察器、目标楼与外圈基线", "ready", result.baseline);

      const alarmWait = await waitForTargetAlarm(page, alarmIds, store.zones, 20_000);
      if (!alarmWait.ok) throw new Error( `data-precondition: 站到摄像头覆盖位后未出现目标组报警（${alarmWait.reason}）`);
      result.alarm = { firstPhase: alarmWait.firstPhase, atMs: alarmWait.ms, source: alarmWait.analysis?.firstAlarm?.row ?? null };
      addStep(testInfo, result, "S1 自然摄像头报警窗口", "observed", result.alarm);

      const observed = await finishObservation(page, { ms: 45_000, maxGapMs: 1_200, pollMs: 100 });
      result.observation = { ok: observed.ok, complete: observed.complete, count: observed.count, maxGapMs: observed.maxGapMs, windowMs: observed.windowMs };
      if (!observed.ok || !observed.complete) throw new Error( `data-precondition: 观察窗口不完整（${observed.reason ?? observed.maxGapMs}）`);
      const entry = firstOfficerEntry(observed.allSamples, rootZone, result.baseline.officerIds);
      const arrival = summarizeOfficerArrival(entry, observed.allSamples, rootZone, baseline);
      result.arrival = { ...arrival, entry };
      await shotEvidence(page, testInfo, result, "ROW-138-officer-arrival.png");
      addStep(testInfo, result, "S1 同一警员首次进入外圈", entry ? "observed" : "timeout", { officerId: entry?.id ?? null, baselineId: entry?.baselineId ?? null, inZoneSamples: arrival.inZoneSamples, outsideBefore: arrival.outsideBefore });

      expect(entry?.previouslyOutside === true && entry?.baselineId === false, `目标楼 ${store.panelRoot} 外圈应出现此前在圈外、非基线的新警员（entry=${JSON.stringify(entry)}）`).toBe(true); // A1
      expect(arrival.inZoneSamples, "进入外圈后应至少继续采样到一次在位姿").toBeGreaterThanOrEqual(1); // A2
      expect(observed.complete, "观察窗口应完整无断档").toBe(true); // A3
      expect(result.alarm.firstPhase === "pending" || result.alarm.firstPhase === "ringing", "自然摄像头警报应建立目标组 pending/ringing").toBe(true); // A4
    } finally {
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});

async function waitForTargetAlarm(page, alarmIds, zones, timeoutMs) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    const snap = await readAlarmSnapshot(page);
    const analysis = analyzeGroupSamples([{ sources: snap?.sources ?? [], alarmPending: snap?.run?.alarmPending, alarmVisible: snap?.alarm?.visible, alarmLabel: snap?.alarm?.label, alarmBars: snap?.hudCounts?.alarmBars ?? 0 }], alarmIds, zones);
    last = analysis;
    if (analysis.anyTargetAlarm) return { ok: true, ms: Date.now() - started, analysis, firstPhase: analysis.firstAlarm?.phase ?? null };
    await page.waitForTimeout(150);
  }
  return { ok: false, ms: Date.now() - started, analysis: last, firstPhase: null, reason: "no-target-alarm" };
}