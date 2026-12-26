/**
 * ROW-156｜RN-1127-0136 / A17｜巡警是否尝试修复电箱。
 * S0: 同店启用电箱+至少 1 个新鲜容器；保存 store 后真实 E 停用并回读 alarm=true；记录电箱与自动复位边界。
 * S1: 真实搜索首柜后安装 observer，随后有界巡警观察；按 analyzeRepairAttempts 检查同一警员 ID、bbPanelId/动作目标与 repair 方法/读条。
 * 硬判据：动作有效、窗口完整、电箱状态可读；未观察到尝试可如实记录，缺目标/动作证据标未知，路过不算。
 * 口径边界：修复观察窗口上限待 D3 核准。
 * Z: finally 停采样、恢复身份。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, analyzeRepairAttempts, disableSecurityPanelWithE, finalizeSecurityCase, findSecurityStore,
  finishObservation, initSecurityCase, pickReachableContainer, prepareEnabledPanel, readBuildingCycle, readRepairWatch, readSecurityPanel,
  saveResult, searchContainerFromStand, shotEvidence, startObservation, summarizeSearch, walkToContainer,
} from "../flows/security-case.mjs";

const ROW_ID = "ROW-156";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-156 巡警是否尝试修复电箱", () => {
  test("停用后首次搜索并在有界窗口观察同目标修复尝试", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, repair: null, cleanup: null };
    saveResult(testInfo, result);
    let identityBefore = null;
    try {
      const init = await initSecurityCase(page, { test, testInfo, rowId: ROW_ID });
      identityBefore = init.identityBefore;
      result.setup = init.setup;
      const store = await findSecurityStore(page, { minContainers: 1, requireCamera: true });
      if (!store) throw new Error( "data-precondition: 无启用电箱+同店摄像头+新鲜容器的商店候选");
      result.store = { panelId: store.panel.id, root: store.panelRoot, alarmIds: [store.panel.alarmId, store.panel.zone].filter(Boolean), containerId: store.containers[0].id };
      const enabled = await prepareEnabledPanel(page, { preferId: store.panel.id });
      if (!enabled.ok) throw new Error( `data-precondition: 启用电箱菜单未就绪（${enabled.reason}）`);
      if (enabled.panel.id !== store.panel.id) throw new Error( `data-precondition: 实际准备的电箱与已选商店不一致（store=${store.panel.id}, prepared=${enabled.panel.id}）`);
      const disabled = await disableSecurityPanelWithE(page, enabled.panel, { reason: `${ROW_ID}-disable`, testInfo });
      if (!disabled.ok) throw new Error( `data-precondition: 真实 E 停用未结算（${disabled.reason ?? "alarm-not-true"}）`);
      const start = await readRepairWatch(page, enabled.panel.id, store.panelRoot);
      if (!start?.panel || start.panel.alarm !== true) throw new Error( "data-precondition: 停用后同一电箱未回到 alarm=true");
      result.repair = { panelStart: start.panel, cycleStart: start.cycle, baselineOfficerIds: (start.officers ?? []).map((o) => String(o.id ?? o.botId ?? "")).filter(Boolean), attempts: null, panelEnd: null, cycleEnd: null };
      await shotEvidence(page, testInfo, result, "ROW-156-repair-attempt-start.png");
      addStep(testInfo, result, "S0 真实停用、电箱与自动复位边界", "ready", { panel: start.panel, cycle: start.cycle });

      const picked = await pickReachableContainer(page, store.containers);
      result.walkCandidates = picked.attempts;
      if (!picked.ok) throw new Error( `data-precondition: 电箱至同店首柜无可达步行路径（${picked.reason}）`);
      const container = picked.container;
      result.store.containerId = container.id;
      const walked = await walkToContainer(page, container, { testInfo, result, reasonPrefix: `${ROW_ID}-walk`, path: picked.path });
      result.walk = { ok: walked.ok, reason: walked.reason, doors: walked.walked?.doors ?? [], segments: walked.walked?.segments?.length ?? 0 };
      if (!walked.ok) throw new Error( `data-precondition: 真实步行未到达首柜（${walked.reason}）`);
      const search = await searchContainerFromStand(page, container, { reason: `${ROW_ID}-first-search`, testInfo });
      const summary = summarizeSearch(search);
      result.search = summary;
      if (!summary.ok) throw new Error( `data-precondition: 停用后首次搜索未完成（${summary.reason}）`);
      const started = await startObservation(page);
      if (!started.ok) throw new Error( `data-precondition: observer 不可用（${started.reason}）`);

      const observed = await finishObservation(page, { ms: 30_000, maxGapMs: 1_200, pollMs: 100 });
      const samples = observed.allSamples ?? [];
      const repair = analyzeRepairAttempts(samples, enabled.panel.id);
      const end = await readRepairWatch(page, enabled.panel.id, store.panelRoot);
      result.observation = { ok: observed.ok, complete: observed.complete, count: observed.count, maxGapMs: observed.maxGapMs, windowMs: observed.windowMs };
      result.repair.attempts = { attempted: repair.attempted, targeted: repair.targeted, repairActionSamples: repair.repairActionSamples, officerIds: repair.officerIds, samples: repair.samples?.slice(0, 20) ?? [] };
      result.repair.panelEnd = end?.panel ?? null;
      result.repair.cycleEnd = end?.cycle ?? null;
      await shotEvidence(page, testInfo, result, "ROW-156-repair-attempt-end.png");
      addStep(testInfo, result, "S1 有界窗口修复尝试", observed.complete ? (repair.attempted ? "observed" : "not-observed") : "incomplete", { observation: result.observation, attempts: result.repair.attempts, panelEnd: end?.panel?.alarm ?? null, panelRepair: end?.panel?.repair ?? null });

      expect(observed.complete, "巡警修复观察窗口应完整无断档").toBe(true); // A1
      expect(summary.ok, `停用后首次真实搜索应完成（${summary.reason ?? "incomplete"}）`).toBe(true); // A2
      expect(Array.isArray(samples) && samples.length >= 1, "窗口内应可读取警员采样").toBe(true); // A3
      expect(end?.panel != null, "窗口结束时应可读取同一电箱 alarm/repair 状态").toBe(true); // A4
    } finally {
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});
