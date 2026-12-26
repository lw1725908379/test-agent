/**
 * ROW-158｜RN-1127-0136 / A19｜巡警观察结束后的再次搜索结算。
 * S0: 同店启用电箱+至少 2 个新鲜容器；保存 store 后真实 E 停用并回读 alarm=true；
 *     真实搜索首柜并完成 30s 有界巡警观察；记录电箱状态与第二柜新鲜度。
 * S1: 对同楼第二柜发起真实搜索，保留目标 key、读条、界面或明确拒绝；不以报警结果判断搜索成功。
 * 硬判据：电箱状态可读、第二柜动作前新鲜、第二次搜索有效完成、观察窗口完整。
 * Z: finally 关闭 UI、恢复身份。
 */
import { test, expect } from "../fixtures.mjs";
import {
  addStep, closeSearchUi, disableSecurityPanelWithE, finalizeSecurityCase, findSecurityStore, finishObservation,
  initSecurityCase, prepareEnabledPanel, readContainerFreshState, readRepairWatch, readSecurityPanel,
  runSecuritySearch, saveResult, shotEvidence, startObservation, summarizeSearch,
} from "../flows/security-case.mjs";

const ROW_ID = "ROW-158";

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-158 巡警观察结束后的再次搜索结算", () => {
  test("停用并完成巡警观察后对第二柜发起真实搜索", async ({ game }, testInfo) => {
    test.setTimeout(540_000);
    const { page } = game;
    const result = { caseId: ROW_ID, steps: [], shots: [], setup: null, firstSearch: null, observation: null, cleanup: null };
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
      result.beforeRepeat = {
        panel: watch?.panel ?? null,
        cycle: watch?.cycle ?? null,
        secondContainerId: second.id,
        secondFresh: secondBefore,
        officerIds: (watch?.officers ?? []).map((o) => String(o.id ?? o.botId ?? "")).filter(Boolean),
      };
      await shotEvidence(page, testInfo, result, "ROW-158-repeat-search-before.png");
      addStep(testInfo, result, "S0 停用、首搜、巡警窗口与第二柜新鲜度", secondBefore.live ? "ready" : "failed", { panelAlarm: watch?.panel?.alarm ?? null, secondFresh: secondBefore, observation: result.observation });

      if (!secondBefore.live || secondBefore.opened === true || secondBefore.looted === true || secondBefore.hidden === true || secondBefore.enabled === false) {
        throw new Error( `data-precondition: 第二柜动作前不新鲜（${JSON.stringify(secondBefore)}）`);
      }
      const attempt = await runSecuritySearch(page, second, { reason: `${ROW_ID}-repeat-search`, testInfo });
      const summary = summarizeSearch(attempt);
      result.repeatSearch = { ...summary, menuOkay: summary.menuOkay, faceOk: summary.faceOk, reachIn: summary.reachIn, completed: summary.ok };
      result.secondAfter = await readContainerFreshState(page, second.id);
      await closeSearchUi(page);
      await shotEvidence(page, testInfo, result, "ROW-158-repeat-search-result.png");
      addStep(testInfo, result, "S1 第二柜真实搜索结算", summary.ok ? "completed" : "rejected-or-incomplete", result.repeatSearch);

      expect(panelStart?.alarm, "停用后同一电箱应保持 alarm=true").toBe(true); // A1
      expect(secondBefore.live === true && secondBefore.opened === false && secondBefore.looted === false, `第二柜动作前应为可读新鲜容器（${JSON.stringify(secondBefore)}）`).toBe(true); // A2
      expect(summary.faceOk === true && summary.reachIn === true && summary.menuOkay === true, `第二柜应到达有效输入路径（face=${summary.faceOk}, reach=${summary.reachIn}, menu=${summary.menuOkay}）`).toBe(true); // A3
      expect(summary.ok, `第二柜真实搜索应完成（${summary.reason ?? "incomplete"}）`).toBe(true); // A4
      expect(observed.complete, "巡警观察窗口应完整无断档").toBe(true); // A5
    } finally {
      await closeSearchUi(page).catch(() => false);
      await finalizeSecurityCase(page, testInfo, result, identityBefore);
    }
  });
});