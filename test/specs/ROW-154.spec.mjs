/**
 * ROW-154｜RN-1127-0135 / A15｜摄像头可观察时犯罪的通缉反馈。
 * S0: 同店启用电箱+摄像头+新鲜容器；读真实 wanted 起点（不用 GM 整形基线）。
 * S1: 对摄像头覆盖容器完成一次真实搜索；采样 run.wanted、city_wanted HUD 与 points/level 背景。
 * 硬判据：动作完成、窗口完整、wanted 前后可读；points/level 只作背景，不以恶名/警报替代 wanted。
 * Z: finally 关 UI、恢复身份。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, closeSearchUi, finalizeSecurityCase, findSecurityStore, finishObservation, initSecurityCase, planCoveredContainer,
  prepareContainerStand, readGroupCounts, saveResult, searchContainerFromStand, shotEvidence, startObservation, summarizeSearch,
} from "../flows/security-case.mjs";

const ROW_ID = "ROW-154";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-154 摄像头可观察时犯罪的通缉反馈", () => {
  test("摄像头覆盖站位真实搜索前后读取 wanted 与通缉 HUD", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, wanted: null, cleanup: null };
    saveResult(testInfo, result);
    let identityBefore = null;
    try {
      const init = await initSecurityCase(page, { test, testInfo, rowId: ROW_ID });
      identityBefore = init.identityBefore;
      result.setup = init.setup;
      const store = await findSecurityStore(page, { minContainers: 1, requireCamera: true });
      if (!store) throw new Error( "data-precondition: 无启用电箱+同店摄像头+新鲜容器的商店候选");
      const covered = await planCoveredContainer(page, store, { indoor: true });
      if (!covered) throw new Error( "data-precondition: 找不到摄像头覆盖的合法容器站位");
      const alarmIds = [store.panel.alarmId, store.panel.zone].filter(Boolean);
      result.store = { panelId: store.panel.id, root: store.panelRoot, alarmIds, cameraId: covered.camera.id, containerId: covered.container.id };
      const started = await startObservation(page);
      if (!started.ok) throw new Error( `data-precondition: observer 不可用（${started.reason}）`);
      const before = await readGroupCounts(page, alarmIds, store.zones);
      const baselineWanted = before.wanted;
      result.wanted = { before: before.wanted, beforeLevel: before.level, beforePoints: before.points, beforeChip: before.wantedChip, beforeUi: before.wantedUi, after: null, afterLevel: null, afterPoints: null, afterChip: null, afterUi: null };
      await shotEvidence(page, testInfo, result, "ROW-154-camera-wanted-before.png");
      addStep(testInfo, result, "S0 动作前真实 wanted 基线", "ready", { wanted: before.wanted, level: before.level, points: before.points, chip: before.wantedChip, ui: before.wantedUi });

      const prepared = await prepareContainerStand(page, covered.container, { standOverride: covered.stand });
      if (!prepared.ok) throw new Error( `data-precondition: 摄像头覆盖站位未就绪（${prepared.reason}）`);
      const search = await searchContainerFromStand(page, covered.container, { reason: `${ROW_ID}-search`, testInfo });
      const summary = summarizeSearch(search);
      result.search = summary;
      const observed = await finishObservation(page, { ms: 4_000, maxGapMs: 1_200, pollMs: 100 });
      const samples = observed.allSamples ?? [];
      const after = await readGroupCounts(page, alarmIds, store.zones);
      const wantedSeries = samples.map((s) => ({ mono: s.mono, wanted: Number(s.wanted ?? 0), points: Number(s.points ?? 0), level: Number(s.level ?? 0) }));
      result.wanted = { ...result.wanted, after: after.wanted, afterLevel: after.level, afterPoints: after.points, afterChip: after.wantedChip, afterUi: after.wantedUi, baselineWanted, maxWanted: wantedSeries.reduce((m, r) => Math.max(m, r.wanted), 0), series: wantedSeries.slice(0, 120) };
      result.observation = { ok: observed.ok, complete: observed.complete, count: observed.count, maxGapMs: observed.maxGapMs, windowMs: observed.windowMs };
      await closeSearchUi(page);
      await shotEvidence(page, testInfo, result, "ROW-154-camera-wanted-after.png");
      addStep(testInfo, result, "S1 搜索后的 wanted 与通缉 HUD", observed.complete ? "observed" : "incomplete", { search: summary, wanted: result.wanted });

      expect(summary.ok, `摄像头覆盖容器真实搜索应完成（${summary.reason ?? "incomplete"}）`).toBe(true); // A1
      expect(result.wanted.before, "动作前 wanted 应为可读数值").toBeGreaterThanOrEqual(0); // A2
      expect(result.wanted.after, "动作后 wanted 应为可读数值").toBeGreaterThanOrEqual(0); // A3
      expect(before.snapshot?.run != null && after.snapshot?.run != null, "动作前后应可读取 run 权威 wanted 来源").toBe(true); // A4
      expect(observed.complete, "搜索后的通缉观察窗口应完整无断档").toBe(true); // A5
    } finally {
      await closeSearchUi(page).catch(() => false);
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});