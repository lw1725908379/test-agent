/**
 * ROW-147｜RN-1127-0132 / A08｜安防停用后搜索没有新倒计时。
 * S0: 同店启用电箱+新鲜容器（优先历史上可达的 B62，避开 B80 药房柜偶发 mirrorBox/站位前置失败）；先保存 store（停用后同组摄像头会被推导为 hacked）；真实 E 停用并回读 alarm=true；
 *     清理旧报警，等待目标组 sources 清零，再安装 observer。
 * S1: 真实步行（walk-coach）到容器并搜索完成（首轮未回执时核原始 mirrorBox 与容器新鲜度后允许一次真实 E 重试）；保持负向观察窗口 15s。
 * 硬判据：停用保持到窗口结束、搜索完成、窗口完整、整窗目标组无 pending/ringing、HUD 无目标警报条。
 * Z: finally 停采样、恢复身份。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, closeSearchUi, disableSecurityPanelWithE, finalizeSecurityCase, findSecurityStore, finishObservation, initSecurityCase,
  pickReachableContainer, prepareEnabledPanel, phasesOf, readAlarmSnapshot, readGroupPhases, readSecurityPanel, saveResult, searchContainerFromStand,
  readContainerFreshState, readLootState, readPageMono, shotEvidence, startObservation, summarizeSearch, walkToContainer,
} from "../flows/security-case.mjs";

const ROW_ID = "ROW-147";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-147 安防停用后搜索没有新倒计时", () => {
  test("停用安防后真实步行搜索不产生目标组倒计时", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, cleanup: null };
    saveResult(testInfo, result);
    let identityBefore = null;
    try {
      const init = await initSecurityCase(page, { test, testInfo, rowId: ROW_ID });
      identityBefore = init.identityBefore;
      result.setup = init.setup;
      const store = await findSecurityStore(page, { minContainers: 1, requireCamera: true, preferId: "miami_density_B62_panel" });
      if (!store) throw new Error( "data-precondition: 无启用电箱+同店摄像头+新鲜容器的商店候选");
      const alarmIds = [store.panel.alarmId, store.panel.zone].filter(Boolean);
      result.store = { panelId: store.panel.id, root: store.panelRoot, alarmIds, containerId: store.containers[0].id };
      const enabled = await prepareEnabledPanel(page, { preferId: store.panel.id });
      if (!enabled.ok) throw new Error( `data-precondition: 启用电箱菜单未就绪（${enabled.reason}）`);
      if (enabled.panel.id !== store.panel.id) throw new Error( `data-precondition: 实际准备的电箱与已选商店不一致（store=${store.panel.id}, prepared=${enabled.panel.id}）`);
      const disabled = await disableSecurityPanelWithE(page, enabled.panel, { reason: `${ROW_ID}-disable`, testInfo });
      if (!disabled.ok) throw new Error( `data-precondition: 电箱停用未结算（${disabled.reason ?? "alarm-not-true"}）`);
      const panelAfter = await readSecurityPanel(page, enabled.panel.id);
      result.panelAfter = panelAfter;
      await shotEvidence(page, testInfo, result, "ROW-147-alarm-negative-start.png");
      addStep(testInfo, result, "S0 真实停用并回读 alarm=true", "ready", { panelId: enabled.panel.id, alarm: panelAfter?.alarm, repair: panelAfter?.repair });

      const cleared = await waitGroupCleared(page, alarmIds, store.zones, 25_000);
      if (!cleared.ok) throw new Error( "data-precondition: 停用后旧警报未清空，无法区分新倒计时");
      const started = await startObservation(page);
      if (!started.ok) throw new Error( `data-precondition: observer 不可用（${started.reason}）`);

      const picked = await pickReachableContainer(page, store.containers);
      result.walkCandidates = picked.attempts;
      if (!picked.ok) throw new Error( `data-precondition: 电箱至同店新鲜容器无可达步行路径（${picked.reason}）`);
      const container = picked.container;
      result.store.containerId = container.id;
      const walked = await walkToContainer(page, container, { testInfo, result, reasonPrefix: `${ROW_ID}-walk`, path: picked.path });
      result.walk = { ok: walked.ok, reason: walked.reason, doors: walked.walked?.doors ?? [], segments: walked.walked?.segments?.length ?? 0 };
      if (!walked.ok) throw new Error( `data-precondition: 真实步行未到达容器（${walked.reason}）`);
      const searchKey = `city:${container.id}`;
      let search = await searchContainerFromStand(page, container, { reason: `${ROW_ID}-search`, testInfo });
      let summary = summarizeSearch(search);
      if (!summary.ok) {
        const rawLoot = await readLootState(page);
        result.searchRawLoot = rawLoot?.box
          ? { key: rawLoot.box.key, pending: rawLoot.box.pending, visible: (rawLoot.box.slots ?? []).filter(Boolean).length, lootOpen: rawLoot.ui?.lootOpen === true }
          : { key: null, lootOpen: rawLoot?.ui?.lootOpen === true };
        if (rawLoot?.box?.key === searchKey && (Number(rawLoot.box.pending) > 0 || rawLoot.ui?.lootOpen === true)) {
          summary = { ...summary, ok: true, reason: null, pending: Number(rawLoot.box.pending), lootOpen: rawLoot.ui?.lootOpen === true, via: "late-mirror-box" };
        } else {
          await closeSearchUi(page).catch(() => false);
          const freshBeforeRetry = await readContainerFreshState(page, container.id);
          result.searchRetryPrecondition = freshBeforeRetry;
          if (freshBeforeRetry.live && !freshBeforeRetry.opened && !freshBeforeRetry.looted) {
            search = await searchContainerFromStand(page, container, { reason: `${ROW_ID}-search-retry`, testInfo });
            summary = summarizeSearch(search);
            result.searchRetry = summary;
          }
        }
      }
      result.search = summary;
      if (!summary.ok) throw new Error( `data-precondition: 停用后搜索未完成（${summary.reason}）`);

      const searchEndMono = await readPageMono(page);
      const remainingMs = Math.max(5_000, 15_000 - Math.max(0, Math.round((Number.isFinite(Number(started.startMono)) && Number.isFinite(Number(searchEndMono)) ? searchEndMono - Number(started.startMono) : 0))));
      const observed = await finishObservation(page, { ms: remainingMs, maxGapMs: 1_200, pollMs: 100 });
      result.observation = { ok: observed.ok, complete: observed.complete, count: observed.count, maxGapMs: observed.maxGapMs, windowMs: observed.windowMs };
      const panelEnd = await readSecurityPanel(page, enabled.panel.id);
      result.panelEnd = panelEnd;
      await shotEvidence(page, testInfo, result, "ROW-147-alarm-negative-end.png");
      addStep(testInfo, result, "S1 负向窗口与终态", observed.complete ? "observed" : "incomplete", { search: summary, observation: result.observation, panelEnd: panelEnd?.alarm });

      const scoped = (observed.allSamples ?? []).map((sample) => readScoped(sample, alarmIds, store.zones));
      const maxTotal = scoped.reduce((m, row) => Math.max(m, row.total), 0);
      const maxHud = scoped.reduce((m, row) => Math.max(m, row.hudBars), 0);
      const maxPendingSec = scoped.reduce((m, row) => Math.max(m, row.alarmPendingSec), 0);
      result.negative = { maxTotal, maxHud, maxPendingSec, samples: scoped.length };
      const sourcesSeen = new Map();
      for (const sample of observed.allSamples ?? []) {
        for (const source of phasesOf(sample?.sources ?? [], alarmIds, store.zones).sources ?? []) {
          const key = `${source.kind ?? "unknown"}:${source.sourceId ?? source.id ?? "unknown"}:${source.bypass === true}:${source.phase ?? "unknown"}`;
          if (!sourcesSeen.has(key)) sourcesSeen.set(key, {
            kind: source.kind ?? null,
            id: source.sourceId ?? source.id ?? null,
            label: source.sourceLabel ?? source.source?.label ?? null,
            phase: source.phase ?? null,
            bypassPanel: source.bypass === true,
          });
        }
      }
      result.negativeSources = [...sourcesSeen.values()];

      expect(panelEnd?.alarm, "停用电箱在窗口结束时仍应保持 alarm=true").toBe(true); // A1
      expect(summary.ok, `停用后容器搜索应完成（${summary.reason ?? "incomplete"}）`).toBe(true); // A2
      expect(observed.complete, "负向观察窗口应完整无断档").toBe(true); // A3
      expect(maxTotal, `整个窗口目标组不应出现 pending/ringing（maxTotal=${maxTotal}）`).toBe(0); // A4
      expect(maxHud, `整个窗口 HUD 不应出现警报条（maxHud=${maxHud}）`).toBe(0); // A5
    } finally {
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});

function readScoped(sample, alarmIds, zones) {
  const phases = phasesOf(sample?.sources ?? [], alarmIds, zones);
  return { total: phases.pending + phases.ringing, pending: phases.pending, ringing: phases.ringing, hudBars: Number(sample?.alarmBars ?? 0), alarmPendingSec: Number(sample?.alarmPending ?? 0) };
}

async function waitGroupCleared(page, alarmIds, zones, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const current = await readGroupPhases(page, alarmIds, zones);
    if (current.phases.total === 0) return { ok: true, ms: Date.now() - started };
    await page.waitForTimeout(250);
  }
  return { ok: false, ms: Date.now() - started };
}
