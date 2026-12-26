/**
 * ROW-140｜RN-1127-0130 / A03｜巡警表现出察觉。
 * S0: 自然摄像头警报 + 读取玩家 ID，等待外圈新进警员。
 * S1: 在留场窗口内跟踪同一警员与目标，按 awarenessEvidence 归因察觉信号。
 * 硬判据：找到同一新进警员、窗口完整、存在可归于目标的察觉证据（attributed 目标 ID / aimed 且有目标归因 / shouted 且有目标归因）；investigate 或通用喊话不足。
 * 口径边界：具体可见锚点仍标 pending-confirmation。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, analyzeGroupSamples, awarenessEvidence, finishObservation, finalizeSecurityCase, findSecurityStore,
  firstOfficerEntry, initSecurityCase, planCoveredContainer, prepareContainerStand, readAlarmSnapshot, readPlayerId,
  saveResult, shotEvidence, startObservation,
} from "../flows/security-case.mjs";

const ROW_ID = "ROW-140";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-140 巡警表现出察觉", () => {
  test("同一外圈警员出现可归于目标的察觉信号", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, cleanup: null, uiEquivalence: "pending-confirmation" };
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
      const playerId = await readPlayerId(page);
      if (playerId == null) throw new Error( "data-precondition: 无法读取玩家 ID");
      const alarmIds = [store.panel.alarmId, store.panel.zone].filter(Boolean);
      result.store = { panelId: store.panel.id, root: store.panelRoot, cameraId: covered.camera.id, containerId: covered.container.id, playerId };
      const started = await startObservation(page);
      if (!started.ok) throw new Error( `data-precondition: observer 不可用（${started.reason}）`);
      const prepared = await prepareContainerStand(page, covered.container, { standOverride: covered.stand });
      if (!prepared.ok) throw new Error( `data-precondition: 摄像头覆盖站位未就绪（${prepared.reason}）`);
      const baselineIds = (started.baseline.officers ?? []).map((o) => String(o.id ?? o.botId ?? "")).filter(Boolean);
      const alarmWait = await waitForTargetAlarm(page, alarmIds, store.zones, 20_000);
      if (!alarmWait.ok) throw new Error( `data-precondition: 未出现目标组报警（${alarmWait.reason}）`);
      await shotEvidence(page, testInfo, result, "ROW-140-awareness-before.png");
      addStep(testInfo, result, "S0 自然报警与目标 ID", "ready", { firstPhase: alarmWait.firstPhase, playerId });

      const observed = await finishObservation(page, { ms: 45_000, maxGapMs: 1_200, pollMs: 100 });
      result.observation = { ok: observed.ok, complete: observed.complete, count: observed.count, maxGapMs: observed.maxGapMs, windowMs: observed.windowMs };
      if (!observed.ok || !observed.complete) throw new Error( `data-precondition: 观察窗口不完整（${observed.reason ?? observed.maxGapMs}）`);
      const entry = firstOfficerEntry(observed.allSamples, store.rootZone, baselineIds);
      const evidence = entry ? awarenessEvidence(entry.id, observed.allSamples, { id: playerId }) : null;
      result.entry = entry;
      result.awareness = evidence;
      await shotEvidence(page, testInfo, result, "ROW-140-awareness-event.png");
      addStep(testInfo, result, "S1 同一警员目标归因察觉", entry ? "observed" : "timeout", { officerId: entry?.id ?? null, attributed: evidence?.attributed, targeted: evidence?.targetAttribution, shouted: evidence?.shouted, aimed: evidence?.aimed, decisions: evidence?.decisions });

      const targetedAware = Boolean(evidence && (evidence.attributed || ((evidence.aimed || evidence.shouted) && evidence.targetAttribution)));
      expect(entry?.previouslyOutside === true && entry?.baselineId === false, `目标楼外圈应出现新进警员（entry=${JSON.stringify(entry)}）`).toBe(true); // A1
      expect(observed.complete, "观察窗口应完整无断档").toBe(true); // A2
      expect(targetedAware, `应存在可归于目标 ${playerId} 的察觉信号（${JSON.stringify(evidence)}）`).toBe(true); // A3
      expect(evidence?.awarenessObserved === true, "应观察到巡警察觉（awarenessObserved）").toBe(true); // A4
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