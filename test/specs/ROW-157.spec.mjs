/**
 * ROW-157｜RN-1127-0136 / A18｜巡警观察窗口后电箱实际状态。
 * S0: 同店启用电箱+新鲜容器；保存 store 后真实 E 停用并回读 alarm=true；记录楼栋 cycle 与起始状态。
 * S1: 首次真实搜索后，在有界窗口持续读取同一电箱 alarm/repair 与楼栋 cycle；记录终态并分类仍停用/已恢复及原因。
 * 硬判据：电箱状态可读、首次搜索完成、窗口完整；未恢复不判失败；恢复但排除不了 buildingReset/其他操作者时原因未知。
 * Z: finally 停采样、恢复身份。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, analyzeRepairAttempts, disableSecurityPanelWithE, finalizeSecurityCase, findSecurityStore,
  initSecurityCase, pickReachableContainer, prepareEnabledPanel, readRepairWatch, saveResult, searchContainerFromStand, shotEvidence,
  summarizeSearch, walkToContainer,
} from "../flows/security-case.mjs";

const ROW_ID = "ROW-157";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-157 巡警观察窗口后电箱实际状态", () => {
  test("停用并首次搜索后有界窗口持续读取电箱状态", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, state: null, cleanup: null };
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
      result.state = { panelStart: start.panel, cycleStart: start.cycle, panelEnd: null, cycleEnd: null, timeline: [], maxGapMs: null, classification: null };
      await shotEvidence(page, testInfo, result, "ROW-157-repair-state-start.png");
      addStep(testInfo, result, "S0 真实停用与起始状态/周期", "ready", { panel: start.panel, cycle: start.cycle });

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

      const windowMs = 30_000;
      const pollMs = 500;
      const startedAt = Date.now();
      let lastAt = startedAt;
      let maxGapMs = 0;
      const watchSamples = [];
      while (Date.now() - startedAt < windowMs) {
        const tick = Date.now();
        const watch = await readRepairWatch(page, enabled.panel.id, store.panelRoot);
        maxGapMs = Math.max(maxGapMs, tick - lastAt);
        lastAt = tick;
        const entry = { elapsedMs: tick - startedAt, panel: watch?.panel ?? null, cycle: watch?.cycle ?? null, officers: (watch?.officers ?? []).map((o) => ({ id: o.id ?? o.botId ?? null, decision: o.decision ?? null, action: o.action ?? null, bbPanelId: o.bbPanelId ?? null })) };
        watchSamples.push(entry);
        if (watch?.panel) result.state.panelEnd = watch.panel;
        if (watch?.cycle) result.state.cycleEnd = watch.cycle;
        await page.waitForTimeout(pollMs);
      }
      maxGapMs = Math.max(maxGapMs, Date.now() - lastAt);
      const complete = watchSamples.length >= 2 && maxGapMs <= 1_500;
      result.state.timeline = watchSamples.filter((row, index) => index === 0 || index === watchSamples.length - 1 || row.panel?.alarm !== watchSamples[index - 1]?.panel?.alarm).slice(0, 30);
      result.state.maxGapMs = maxGapMs;
      result.state.sampleCount = watchSamples.length;
      result.state.windowMs = Date.now() - startedAt;

      const endPanel = result.state.panelEnd;
      const cycleStart = result.state.cycleStart?.cycle ?? null;
      const cycleEnd = result.state.cycleEnd?.cycle ?? null;
      const cycleTransition = Boolean(cycleStart && cycleEnd && (cycleStart.resetAt !== cycleEnd.resetAt || Number(cycleEnd.leftSec ?? 0) > Number(cycleStart.leftSec ?? 0) + 2 || cycleStart.prolongs !== cycleEnd.prolongs));
      const officerSamples = watchSamples.map((row) => ({ mono: row.elapsedMs, officers: row.officers }));
      const repair = analyzeRepairAttempts(officerSamples, enabled.panel.id);
      const officerRepairEvidence = repair.attempted && (repair.targeted || repair.repairActionSamples > 0);
      const classification = endPanel?.alarm === true
        ? "still-disabled"
        : endPanel?.alarm === false
          ? (cycleTransition ? "recovered-cycle-reset-or-unknown" : (officerRepairEvidence ? "recovered-officer-repair-candidate" : "recovered-reason-unknown"))
          : "unknown";
      result.state.classification = classification;
      result.state.cycleTransition = cycleTransition;
      result.state.officerRepair = { attempted: repair.attempted, targeted: repair.targeted, repairActionSamples: repair.repairActionSamples, officerIds: repair.officerIds };
      await shotEvidence(page, testInfo, result, "ROW-157-repair-state-end.png");
      addStep(testInfo, result, "S1 有界窗口电箱终态与归因边界", complete ? "observed" : "incomplete", { complete, maxGapMs, panelStartAlarm: start.panel.alarm, panelEndAlarm: endPanel?.alarm ?? null, panelRepair: endPanel?.repair ?? null, cycleTransition, classification, officerRepair: result.state.officerRepair });

      expect(summary.ok, `停用后首次真实搜索应完成（${summary.reason ?? "incomplete"}）`).toBe(true); // A1
      expect(endPanel != null && typeof endPanel.alarm === "boolean", "窗口结束时应可读取同一电箱 alarm 状态").toBe(true); // A2
      expect(complete, `有界状态观察窗口应完整无断档（maxGapMs=${maxGapMs}, samples=${watchSamples.length}）`).toBe(true); // A3
      expect(classification !== "unknown", `应能按实际状态分类终态（${classification}）`).toBe(true); // A4
    } finally {
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});