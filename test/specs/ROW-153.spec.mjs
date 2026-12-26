/**
 * ROW-153｜RN-1127-0135 / A14｜摄像头可观察时犯罪的报警反馈。
 * S0: 同店启用电箱+摄像头+新鲜容器；只读规划被摄像头覆盖的合法站位；记录动作前同组来源/HUD 基线。
 * S1: 真实 TP 到覆盖站位并完成一次真实搜索（不取物），记录动作后同组来源阶段、HUD、首次观测时间；区分动作前已有与动作后出现。
 * 硬判据：动作有效（搜索完成）、窗口完整、同组来源可读；不凭先后推断因果。
 * 口径边界：动作与报警窗口待确认。
 * Z: finally 关 UI、恢复身份。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, analyzeGroupSamples, closeSearchUi, finalizeSecurityCase, findSecurityStore, finishObservation, initSecurityCase, planCoveredContainer,
  prepareContainerStand, readAlarmBaseline, readGroupCounts, saveResult, searchContainerFromStand, shotEvidence,
  startObservation, summarizeSearch,
} from "../flows/security-case.mjs";

const ROW_ID = "ROW-153";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-153 摄像头可观察时犯罪的报警反馈", () => {
  test("摄像头覆盖站位真实搜索后记录同组报警反馈", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, cleanup: null };
    saveResult(testInfo, result);
    let identityBefore = null;
    try {
      const init = await initSecurityCase(page, { test, testInfo, rowId: ROW_ID });
      identityBefore = init.identityBefore;
      result.setup = init.setup;
      let store = null;
      let covered = null;
      const planStart = Date.now();
      const planTries = [];
      // 产品 buildingReset.ts:298-312 按栋 180s 复位摄像头/电箱/容器；联机 AOI 交互物与碰撞网格也是流式就绪。
      // 只读规划在状态收敛前可能暂时找不到「摄像头视锥 ∩ 新鲜容器合法站位」，按产品状态有界轮询，不 skip、不放宽硬断言。
      while (Date.now() - planStart < 120_000) {
        const candidate = await findSecurityStore(page, { minContainers: 1, requireCamera: true });
        covered = candidate ? await planCoveredContainer(page, candidate, { indoor: true }).catch(() => null) : null;
        planTries.push({ at: new Date().toISOString(), panelId: candidate?.panel?.id ?? null, containers: candidate?.containers?.length ?? 0,
          cameras: candidate?.cameras?.map((cam) => cam.id) ?? [], covered: covered ? { containerId: covered.container.id, cameraId: covered.camera.id } : null });
        if (covered) { store = candidate; break; }
        await page.waitForTimeout(3_000);
      }
      result.plan = { tries: planTries.length, waitedMs: Date.now() - planStart, attempts: planTries };
      console.log(new Date().toISOString(), "[chain]", ROW_ID, "covered-plan", JSON.stringify(result.plan));
      if (!store) throw new Error( "data-precondition: 无启用电箱+同店摄像头+新鲜容器的商店候选");
      if (!covered) throw new Error( "data-precondition: 找不到摄像头覆盖的合法容器站位");
      const alarmIds = [store.panel.alarmId, store.panel.zone].filter(Boolean);
      result.store = { panelId: store.panel.id, root: store.panelRoot, alarmIds, cameraId: covered.camera.id, containerId: covered.container.id };
      const started = await startObservation(page);
      if (!started.ok) throw new Error( `data-precondition: observer 不可用（${started.reason}）`);
      const before = await readAlarmBaseline(page);
      const beforeGroup = await readGroupCounts(page, alarmIds, store.zones);
      const baselineKeys = new Set((before?.sources ?? []).map((s) => `${s.id ?? ""}|${s.phase ?? ""}|${s.kind ?? ""}`));
      result.before = { sources: before?.sources ?? [], pending: beforeGroup.pending, ringing: beforeGroup.ringing, total: beforeGroup.total, hudBars: beforeGroup.hudBars, alarmVisible: before?.alarm?.visible === true };
      await shotEvidence(page, testInfo, result, "ROW-153-camera-alarm-before.png");
      addStep(testInfo, result, "S0 动作前同组报警基线", "ready", result.before);

      const prepared = await prepareContainerStand(page, covered.container, { standOverride: covered.stand });
      if (!prepared.ok) throw new Error( `data-precondition: 摄像头覆盖站位未就绪（${prepared.reason}）`);
      const search = await searchContainerFromStand(page, covered.container, { reason: `${ROW_ID}-search`, testInfo });
      const summary = summarizeSearch(search);
      result.search = summary;
      const observed = await finishObservation(page, { ms: 12_000, maxGapMs: 1_200, pollMs: 100 });
      const after = observed.after;
      const group = analyzeGroupSamples(observed.allSamples ?? [], alarmIds, store.zones);
      const afterGroup = await readGroupCounts(page, alarmIds, store.zones);
      const newSources = group.seenSources.filter((src) => !baselineKeys.has(`${src.id ?? ""}|${src.phase ?? ""}|${src.kind ?? ""}`));
      result.after = { sources: after?.sources ?? [], pending: afterGroup.pending, ringing: afterGroup.ringing, total: afterGroup.total, hudBars: afterGroup.hudBars, alarmVisible: after?.alarm?.visible === true, alarmLabel: after?.alarm?.label ?? null };
      result.observation = { ok: observed.ok, complete: observed.complete, count: observed.count, maxGapMs: observed.maxGapMs, windowMs: observed.windowMs };
      result.group = { firstAlarm: group.firstAlarm, firstHud: group.firstHud, maxPending: group.maxPending, maxRinging: group.maxRinging, maxAlarmBars: group.maxAlarmBars, newSources };
      await closeSearchUi(page);
      await shotEvidence(page, testInfo, result, "ROW-153-camera-alarm-after.png");
      addStep(testInfo, result, "S1 搜索后同组报警反馈", observed.complete ? "observed" : "incomplete", { search: summary, after: result.after, group: result.group });

      expect(summary.ok, `摄像头覆盖容器真实搜索应完成（${summary.reason ?? "incomplete"}）`).toBe(true); // A1
      expect(observed.complete, "搜索后的报警观察窗口应完整无断档").toBe(true); // A2
      expect(before != null && after != null, "动作前后应可读取权威报警快照").toBe(true); // A3
      expect(Array.isArray(before?.sources) && Array.isArray(after?.sources), "动作前后应可读取 alarmSources 来源列表").toBe(true); // A4
      expect(after?.run != null, "动作后 run 权威状态应可读").toBe(true); // A5
    } finally {
      await closeSearchUi(page).catch(() => false);
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});
