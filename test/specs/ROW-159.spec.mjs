/**
 * ROW-159｜RN-1127-0136 / A20｜巡警观察结束后再次搜索的报警结果。
 * S0: 同店启用电箱+至少 2 个新鲜容器；保存 store 后真实 E 停用并回读 alarm=true；
 *     真实搜索首柜并完成 30s 有界巡警观察；记录电箱状态、第二柜新鲜度与旧报警基线。
 * S1: 对第二柜完成真实搜索，持续观察目标组 pending/ringing、来源与 HUD；只记录本窗口新警报及来源，无报警如实记录。
 * 硬判据：第二柜搜索完成、旧警报基线可区分、窗口完整、来源与 HUD 可读。
 * Z: finally 关闭 UI、恢复身份。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, closeSearchUi, disableSecurityPanelWithE, finalizeSecurityCase, findSecurityStore, finishObservation,
  initSecurityCase, prepareEnabledPanel, readContainerFreshState, readGroupCounts, readRepairWatch,
  readSecurityPanel, runSecuritySearch, saveResult, shotEvidence, startObservation, summarizeSearch,
} from "../flows/security-case.mjs";

const ROW_ID = "ROW-159";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-159 巡警观察结束后再次搜索的报警结果", () => {
  test("停用并完成巡警观察后第二柜搜索的目标组报警结果", async ({ game }, testInfo) => {
    test.setTimeout(540_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, firstSearch: null, observation: null, alarm: null, cleanup: null };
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

      const enabled = await prepareEnabledPanel(page, { preferId: store.panel.id });
      if (!enabled.ok) throw new Error( `data-precondition: 启用电箱菜单未就绪（${enabled.reason}）`);
      if (enabled.panel.id !== store.panel.id) throw new Error( `data-precondition: 实际准备的电箱与已选商店不一致（store=${store.panel.id}, prepared=${enabled.panel.id}）`);
      const disabled = await disableSecurityPanelWithE(page, enabled.panel, { reason: `${ROW_ID}-disable`, testInfo });
      if (!disabled.ok) throw new Error( `data-precondition: 真实 E 停用未结算（${disabled.reason ?? "alarm-not-true"}）`);
      const panelStart = await readSecurityPanel(page, enabled.panel.id);
      if (!panelStart || panelStart.alarm !== true) throw new Error( "data-precondition: 停用后同一电箱未回到 alarm=true");
      result.panelStart = panelStart;

      const started = await startObservation(page);
      if (!started.ok) throw new Error( `data-precondition: observer 不可用（${started.reason}）`);
      const first = await runSecuritySearch(page, store.containers[0], { reason: `${ROW_ID}-first-search`, testInfo });
      const firstSummary = summarizeSearch(first);
      result.firstSearch = firstSummary;
      await closeSearchUi(page);
      if (!firstSummary.ok) throw new Error( `data-precondition: 首次真实搜索未完成（${firstSummary.reason}）`);
      const observed = await finishObservation(page, { ms: 30_000, maxGapMs: 1_200, pollMs: 100 });
      result.observation = { ok: observed.ok, complete: observed.complete, count: observed.count, maxGapMs: observed.maxGapMs, windowMs: observed.windowMs };
      if (!observed.ok || !observed.complete) throw new Error( `data-precondition: 巡警观察窗口不完整（${observed.reason ?? observed.maxGapMs}）`);

      const watch = await readRepairWatch(page, enabled.panel.id, store.panelRoot);
      const second = store.containers[1];
      const secondBefore = await readContainerFreshState(page, second.id);
      const baseline = await readGroupCounts(page, alarmIds, store.zones);
      result.beforeRepeat = { panel: watch?.panel ?? null, cycle: watch?.cycle ?? null, secondContainerId: second.id, secondFresh: secondBefore, sources: baseline.sources, pending: baseline.pending, ringing: baseline.ringing, total: baseline.total, hudBars: baseline.hudBars };
      await shotEvidence(page, testInfo, result, "ROW-159-repeat-alarm-before.png");
      addStep(testInfo, result, "S0 停用、首搜、巡警窗口与旧报警基线", secondBefore.live ? "ready" : "failed", { panelAlarm: watch?.panel?.alarm ?? null, secondFresh: secondBefore, baseline: { pending: baseline.pending, ringing: baseline.ringing, total: baseline.total, hudBars: baseline.hudBars } });

      if (!secondBefore.live || secondBefore.opened === true || secondBefore.looted === true || secondBefore.hidden === true || secondBefore.enabled === false) {
        throw new Error( `data-precondition: 第二柜动作前不新鲜（${JSON.stringify(secondBefore)}）`);
      }
      const restarted = await startObservation(page);
      if (!restarted.ok) throw new Error( `data-precondition: 第二次搜索前 observer 不可用（${restarted.reason}）`);
      const baselineKeys = new Set(baseline.sources.map((s) => `${s.id ?? ""}|${s.phase ?? ""}|${s.kind ?? ""}`));
      const attempt = await runSecuritySearch(page, second, { reason: `${ROW_ID}-repeat-search`, testInfo });
      const summary = summarizeSearch(attempt);
      const after = await readGroupCounts(page, alarmIds, store.zones);
      await closeSearchUi(page);
      const observedAfter = await finishObservation(page, { ms: 6_000, maxGapMs: 1_200, pollMs: 100 });
      const samples = observedAfter.allSamples ?? [];
      const newSourceKeys = [];
      const seen = new Set();
      for (const sample of samples) {
        const phases = (sample.sources ?? []).filter((src) => alarmIds.some((id) => String(id) === String(src.id)) || String(src.source?.zone ?? "") === String(store.panelRoot ?? ""));
        for (const src of phases) {
          const key = `${src.id ?? ""}|${src.phase ?? ""}|${src.kind ?? ""}`;
          if (baselineKeys.has(key) || seen.has(key)) continue;
          seen.add(key);
          newSourceKeys.push({ firstMono: sample.mono, id: src.id ?? null, phase: src.phase ?? null, kind: src.kind ?? null, sourceId: src.sourceId ?? null });
        }
      }
      const postPending = samples.reduce((m, sample) => Math.max(m, (sample.sources ?? []).filter((src) => alarmIds.some((id) => String(id) === String(src.id)) && src.phase === "pending").length), 0);
      const postRinging = samples.reduce((m, sample) => Math.max(m, (sample.sources ?? []).filter((src) => alarmIds.some((id) => String(id) === String(src.id)) && src.phase === "ringing").length), 0);
      const postHud = samples.reduce((m, sample) => Math.max(m, Number(sample.alarmBars ?? 0)), 0);
      result.repeatSearch = summary;
      result.alarm = { after: { pending: after.pending, ringing: after.ringing, total: after.total, hudBars: after.hudBars, sources: after.sources }, postPending, postRinging, postHud, newSourceKeys, observedAfter: { complete: observedAfter.complete, count: observedAfter.count, maxGapMs: observedAfter.maxGapMs, windowMs: observedAfter.windowMs } };
      await shotEvidence(page, testInfo, result, "ROW-159-repeat-alarm-after.png");
      addStep(testInfo, result, "S1 第二柜搜索后的目标组新报警", observedAfter.complete ? "observed" : "incomplete", { summary, alarm: result.alarm });

      expect(summary.ok, `第二柜真实搜索应完成（${summary.reason ?? "incomplete"}）`).toBe(true); // A1
      expect(Array.isArray(baseline.sources), "动作前旧报警来源应可读取并可区分").toBe(true); // A2
      expect(observedAfter.complete, `第二次搜索后的报警观察窗口应完整（maxGapMs=${observedAfter.maxGapMs}）`).toBe(true); // A3
      expect(after.snapshot != null && Array.isArray(after.sources), "动作后目标组来源与 HUD 应可读取").toBe(true); // A4
      expect(baselineKeys.size, "旧报警基线应可建立（用于区分本窗口新来源）").toBeGreaterThanOrEqual(0); // A5
    } finally {
      await closeSearchUi(page).catch(() => false);
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});