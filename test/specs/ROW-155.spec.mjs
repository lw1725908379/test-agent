/**
 * ROW-155｜RN-1127-0135 / A16｜摄像头可观察时犯罪的巡警反馈。
 * S0: 同店启用电箱+摄像头+新鲜容器；记录动作前警员 ID/位置/动作/决策基线与观测范围。
 * S1: 对摄像头覆盖容器完成一次真实搜索；在固定窗口跟踪警员 ID、位姿、动作与决策变化。
 * 硬判据：动作有效、窗口完整、警员 observation 可读；未见反应如实记录，不判失败。
 * 口径边界：AOI、遮挡、与既有巡逻/警报的归因边界待确认。
 * Z: finally 关 UI、恢复身份。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, closeSearchUi, finalizeSecurityCase, findSecurityStore, finishObservation, initSecurityCase,
  planCoveredContainer, prepareContainerStand, readOfficerSnapshot, saveResult, searchContainerFromStand,
  shotEvidence, startObservation, summarizeSearch,
} from "../flows/security-case.mjs";

const ROW_ID = "ROW-155";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-155 摄像头可观察时犯罪的巡警反馈", () => {
  test("摄像头覆盖站位真实搜索后固定窗口跟踪巡警反馈", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, patrol: null, cleanup: null };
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
      result.store = { panelId: store.panel.id, root: store.panelRoot, rootZone: store.rootZone?.id ?? null, cameraId: covered.camera.id, containerId: covered.container.id };
      const officersBefore = await readOfficerSnapshot(page);
      const baselineOfficers = (officersBefore ?? []).map((officer) => ({ id: officer.id ?? officer.botId ?? null, x: officer.x, z: officer.z, decision: officer.decision, treeState: officer.treeState, aiState: officer.aiState, action: officer.action ?? null, vehicle: officer.vehicle === true }));
      const started = await startObservation(page);
      if (!started.ok) throw new Error( `data-precondition: observer 不可用（${started.reason}）`);
      const prepared = await prepareContainerStand(page, covered.container, { standOverride: covered.stand });
      if (!prepared.ok) throw new Error( `data-precondition: 摄像头覆盖站位未就绪（${prepared.reason}）`);
      result.patrol = { baselineIds: baselineOfficers.map((o) => String(o.id ?? "")).filter(Boolean), baseline: baselineOfficers, observation: null, officers: null };
      await shotEvidence(page, testInfo, result, "ROW-155-camera-patrol-before.png");
      addStep(testInfo, result, "S0 动作前巡警基线与 observer", "ready", { officerCount: baselineOfficers.length, baselineIds: result.patrol.baselineIds });

      const search = await searchContainerFromStand(page, covered.container, { reason: `${ROW_ID}-search`, testInfo });
      const summary = summarizeSearch(search);
      result.search = summary;
      await closeSearchUi(page);
      const observed = await finishObservation(page, { ms: 15_000, maxGapMs: 1_200, pollMs: 100 });
      const samples = observed.samples ?? [];
      const officerRows = [];
      const seen = new Map();
      for (const sample of samples) {
        for (const officer of sample.officers ?? []) {
          const id = String(officer?.id ?? officer?.botId ?? "");
          if (!id) continue;
          if (!seen.has(id)) seen.set(id, { id, samples: 0, decisions: [], actions: [], firstMono: sample.mono, lastMono: sample.mono });
          const rec = seen.get(id);
          rec.samples += 1;
          rec.lastMono = sample.mono;
          if (officer.decision && !rec.decisions.includes(officer.decision)) rec.decisions.push(officer.decision);
          const action = officer.action?.method ?? officer.action?.kind ?? null;
          if (action && !rec.actions.includes(action)) rec.actions.push(action);
        }
      }
      result.patrol.observation = { ok: observed.ok, complete: observed.complete, count: observed.count, maxGapMs: observed.maxGapMs, windowMs: observed.windowMs };
      result.patrol.officers = [...seen.values()];
      const afterOfficers = await readOfficerSnapshot(page);
      result.patrol.after = (afterOfficers ?? []).map((officer) => ({ id: officer.id ?? officer.botId ?? null, x: officer.x, z: officer.z, decision: officer.decision, treeState: officer.treeState, action: officer.action ?? null }));
      await shotEvidence(page, testInfo, result, "ROW-155-camera-patrol-after.png");
      addStep(testInfo, result, "S1 固定窗口巡警观测", observed.complete ? "observed" : "incomplete", { search: summary, observation: result.patrol.observation, officers: result.patrol.officers });

      expect(summary.ok, `摄像头覆盖容器真实搜索应完成（${summary.reason ?? "incomplete"}）`).toBe(true); // A1
      expect(observed.complete, "巡警反馈观察窗口应完整无断档").toBe(true); // A2
      expect(Array.isArray(samples) && samples.length >= 1, "固定窗口内应可读取警员 observation 采样").toBe(true); // A3
      expect(started.baseline != null && Array.isArray(started.baseline.sources), "动作前应可读取权威 run/来源基线").toBe(true); // A4
    } finally {
      await closeSearchUi(page).catch(() => false);
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});