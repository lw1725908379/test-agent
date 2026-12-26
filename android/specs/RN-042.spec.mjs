/*
 * RN-042 Android：完成一次执勤并产生合法收入 → 结束执勤 → 以平民身份回前台「领取薪酬」
 * → 领取后再尝试开始执勤，因罚没箱未清空被拦截。
 *
 * 产品源码（只读 D:/codes/redname）：
 * - 结算 `core/systems/police/salary.ts:16-28` settlePoliceSalary：结束执勤把
 *   shift.earnings 折进 chest（并可能发一枚警徽），受 POLICE_SALARY_LIMIT 约束。
 * - 罚没箱拦截 `police/index.ts:248-258` roleChangeBlock：policeSalaryValue>0 →
 *   CHEST_NOT_EMPTY_TEXT「请先领完执勤奖励」→ joinPoliceBlock → deskOptions duty.blocked。
 * - 领薪 `police/index.ts:420-520` claimSalary/registerBox("policeSalary")：仅 civilian+
 *   atDesk+salaryValue>0；`police/index.ts:2588` done salary → openBox(`policeSalary:<id>`)，
 *   面板标题 DUTY_REWARDS_TITLE「执勤奖励」（`ui-mobile/panels/inventory.ts:548`）。
 * - 合法收入 `police/index.ts:2988-3026` copKilled→recordPoliceKill→pay("kill") → shift.earnings。
 *
 * 前置构造（GM 仅 setup）：SPAWN_ENEMY camper + AI_CONTROL freeze，真实开火击杀取得合法收入；
 * 若本班收入为 0，用产品前台入职→击杀→结束执勤链路补齐。GM 不给钱、不写 chest。
 * 清理：SPAWN_ENEMY clear、身份按基线恢复；已领取的薪酬是预期持久副作用并记录。
 * 断点：S1 执勤+收入、S2 结束执勤入箱、S3 平民领薪、S4 罚没箱拦截再入职。
 * 结果含中文业务 frontendDisplay（由 assert.json 合同与 displayBuilder 派生），不伪造通过。
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {runOpenAreaTp} from '../flows/open-area-tp.mjs';
import {readCurrencyAmount} from '../flows/city-fence-cash.mjs';
import {evaluateChestBlock, evaluateDeskMenu, evaluateSalaryClaim, evaluateShiftIncome} from '../flows/police-desk.mjs';
import {
  claimPendingSalary, cuffLiveTarget, endDutyThroughDesk, jailCuffedTarget, joinDutyThroughDesk,
  preparePoliceDesk, readLootPanel, rejectBotBribeIfOpen, sampleDutyEarnings, spawnSurrenderedTarget,
  tapDeskRow, tapRect, waitPanels,
} from '../flows/police-desk-stage.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-042.assert.json'), 'utf8'));
const CASE_ID = 'RN-042';
const SHOTS = ['01-shift-income.png', '02-salary-box.png', '03-salary-claimed.png', '04-chest-blocked.png'];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', onDuty: 'verified', income: 'verified', settled: 'verified',
  civilian: 'verified', salaryBox: 'verified', salaryClaimed: 'verified',
  chestBlock: 'verified', cleanup: 'verified', screenshots: 'verified',
});

function describeDisplay(result) {
  const g = result.gates || {};
  const bad = String(result.reason || '').slice(0, 100);
  const state = ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed';
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status: state, message: `${fail}${bad ? `（${bad}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.income === 'verified', '已执勤并取得合法收入', '执勤收入前置未完成'),
    step(g.settled === 'verified' && g.civilian === 'verified', '结束执勤后收入进入罚没箱并恢复平民', '结束执勤结算未验证'),
    step(g.salaryBox === 'verified' && g.salaryClaimed === 'verified', '平民身份在前台领取薪酬到背包', '领取薪酬未验证'),
    step(g.chestBlock === 'verified', '罚没箱未清空时开始执勤被拦截', '罚没箱拦截未验证'),
  ];
}
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

test('RN-042 结束执勤结算与领取薪酬', async ({}, info) => {
  test.setTimeout(900_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '结束执勤结算与领取薪酬', module: '07 警察执勤与执法',
    scope: 'police-shift-settle-and-claim-salary', info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'income'], ['A2', 'settled'], ['A3', 'salaryBox'], ['A4', 'salaryClaimed'], ['A5', 'chestBlock']],
    shotNames: SHOTS, displayBuilder,
  });
  const result = runtime.result;
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    await runtime.runStep('S1', 'shift-with-income', async () => {
      await runtime.dismissBlockingPanels();
      await runtime.setIdentityBaseline();
      const onFoot = await runOpenAreaTp({
        readStatus: () => runtime.readStatus(), readEntities: () => runtime.readEntities(),
        teleport: point => runtime.teleport(point), readUi: () => runtime.readUi(),
        readDom: () => runtime.readSceneDom(), expectedScene: 'roam',
        onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
      });
      if (!onFoot.ok) throw new Error(`${onFoot.status}: ${onFoot.reason}`);
      runtime.setGate('entry', 'verified'); runtime.setGate('onFoot', 'verified');
      const duty = await joinDutyThroughDesk(runtime);
      if (!duty.ok) throw new Error(`${duty.status}: ${duty.reason}`);
      runtime.setGate('onDuty', 'verified');
      // Lawful income comes from the product custody chain: surrender → real cuff
      // → send to jail (`rewardArrest` → `pay("arrest")` → shift.earnings).
      const spawned = await spawnSurrenderedTarget(runtime);
      if (!spawned.ok) throw new Error(`${spawned.status}: ${spawned.reason}`);
      const cuff = await cuffLiveTarget(runtime);
      if (!cuff.ok) throw new Error(`${cuff.status}: ${cuff.reason}`);
      const offerCleared = await rejectBotBribeIfOpen(runtime);
      if (!offerCleared.ok) throw new Error(`${offerCleared.status}: ${offerCleared.reason}`);
      const jailed = await jailCuffedTarget(runtime);
      if (!jailed.ok) throw new Error(`${jailed.status}: ${jailed.reason}`);
      const sampled = await sampleDutyEarnings(runtime);
      if (!sampled.ok) throw new Error(`${sampled.status}: ${sampled.reason}`);
      const income = evaluateShiftIncome({jailed: true, earnings: sampled.earnings});
      if (!income.ok) throw new Error(`${income.status}: ${income.reason}`);
      result.income = {earnings: income.earnings, earningsText: sampled.earningsText,
        targetId: spawned.target.id, jailed: true};
      runtime.setGate('income', 'verified');
      await runtime.takeScreenshot(SHOTS[0], 'S1:shift-income', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S1', {id: 'S1', name: 'shift-income', status: 'executed'});
      return result.income;
    });

    await runtime.runStep('S2', 'end-duty-settles-chest', async () => {
      const ended = await endDutyThroughDesk(runtime);
      if (!ended.ok) throw new Error(`${ended.status}: ${ended.reason}`);
      result.settle = {earningsText: ended.earnings};
      runtime.setGate('settled', 'verified');
      runtime.setGate('civilian', 'verified');
      runtime.setStep('S2', {id: 'S2', name: 'end-duty-settled', status: 'executed'});
      return result.settle;
    });

    await runtime.runStep('S3', 'claim-salary-as-civilian', async () => {
      const desk = await preparePoliceDesk(runtime);
      if (!desk.ok) throw new Error(`${desk.status}: ${desk.reason}`);
      const menu = evaluateDeskMenu(desk.prepared.ui, {expect: {duty: 'start', salary: true}});
      if (!menu.ok) throw new Error(`data-precondition: ${menu.reasons[0]}`);
      const beforeDom = await runtime.readSceneDom();
      const cashBefore = readCurrencyAmount(beforeDom, 'cash');
      const depositBefore = readCurrencyAmount(beforeDom, 'deposit');
      await tapDeskRow(runtime, {menuId: desk.menu.id, deskId: desk.desk.id, optionId: 'salary'});
      const box = await waitPanels(runtime, ['loot'], {timeoutMs: 8000});
      const loot = await readLootPanel(runtime);
      if (!box.ok || !loot.ok) throw new Error('data-precondition: salary-box-not-opened');
      runtime.setGate('salaryBox', 'verified');
      await runtime.takeScreenshot(SHOTS[1], 'S3:salary-box', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      const takeAll = (loot.view ?? {}).takeAllRect ?? null;
      if (!takeAll) throw new Error('oracle-invalid: salary-take-all-unexposed');
      const tapped = await tapRect(runtime, takeAll, (await runtime.readSceneDom()).viewport);
      if (!tapped.ok) throw new Error(`env-block: ${tapped.reason}`);
      const closed = await runtime.waitFor(async () => {
        const dom = await runtime.readSceneDom();
        return {ok: !(dom.panelIds ?? []).includes('loot'), dom};
      }, {timeoutMs: 10_000, pollMs: 200, label: 'salary-box-closed'});
      const afterDom = await runtime.readSceneDom();
      const cashAfter = readCurrencyAmount(afterDom, 'cash');
      const depositAfter = readCurrencyAmount(afterDom, 'deposit');
      const verdict = evaluateSalaryClaim({panelOpened: true, takeAllDelivered: tapped.delivered === true,
        panelClosed: closed.ok, cashBefore: cashBefore.amount, cashAfter: cashAfter.amount,
        depositBefore: depositBefore.amount, depositAfter: depositAfter.amount});
      if (!verdict.ok) throw new Error(`${verdict.status}: ${verdict.reason}`);
      result.salary = {delta: verdict.delta, cashDelta: verdict.cashDelta, depositDelta: verdict.depositDelta};
      runtime.setGate('salaryClaimed', 'verified');
      await runtime.takeScreenshot(SHOTS[2], 'S3:salary-claimed', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S3', {id: 'S3', name: 'salary-claimed', status: 'executed', delta: verdict.delta});
      return result.salary;
    });

    await runtime.runStep('S4', 'chest-blocks-new-duty', async () => {
      // take-all usually empties the chest. If so, construct a leftover chest
      // with another product shift (join → jail income → end) and do NOT claim.
      let desk = await preparePoliceDesk(runtime);
      if (!desk.ok) throw new Error(`${desk.status}: ${desk.reason}`);
      let duty = desk.prepared.ui.hudMenu.options.find(option => option.id === 'duty') ?? null;
      if (!duty) throw new Error('oracle-invalid: duty-row-missing');
      if (!duty.blocked) {
        const rejoined = await joinDutyThroughDesk(runtime);
        if (!rejoined.ok) throw new Error(`${rejoined.status}: ${rejoined.reason}`);
        const spawned = await spawnSurrenderedTarget(runtime);
        if (!spawned.ok) throw new Error(`${spawned.status}: ${spawned.reason}`);
        const cuff = await cuffLiveTarget(runtime);
        if (!cuff.ok) throw new Error(`${cuff.status}: ${cuff.reason}`);
        const offerCleared = await rejectBotBribeIfOpen(runtime);
        if (!offerCleared.ok) throw new Error(`${offerCleared.status}: ${offerCleared.reason}`);
        const jailed = await jailCuffedTarget(runtime);
        if (!jailed.ok) throw new Error(`${jailed.status}: ${jailed.reason}`);
        const ended = await endDutyThroughDesk(runtime);
        if (!ended.ok) throw new Error(`${ended.status}: ${ended.reason}`);
        desk = await preparePoliceDesk(runtime);
        if (!desk.ok) throw new Error(`${desk.status}: ${desk.reason}`);
        duty = desk.prepared.ui.hudMenu.options.find(option => option.id === 'duty') ?? null;
      }
      const verdict = evaluateChestBlock({dutyBlocked: Boolean(duty?.blocked)});
      if (!verdict.ok) throw new Error(`${verdict.status}: ${verdict.reason}`);
      const dom = await runtime.readSceneDom();
      const panelsBefore = dom.panelIds ?? [];
      await tapDeskRow(runtime, {menuId: desk.menu.id, deskId: desk.desk.id, optionId: 'duty'});
      const after = await runtime.readSceneDom();
      const opened = (after.panelIds ?? []).filter(id => ['policeEquip', 'policeDuty'].includes(id) && !panelsBefore.includes(id));
      const blocked = evaluateChestBlock({dutyBlocked: true, openedPanels: opened});
      if (!blocked.ok) throw new Error(`${blocked.status}: ${blocked.reason}`);
      result.chestBlock = {blocked: true, reason: duty.blocked, panelsAfter: after.panelIds ?? []};
      runtime.setGate('chestBlock', 'verified');
      await runtime.takeScreenshot(SHOTS[3], 'S4:chest-blocked', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S4', {id: 'S4', name: 'chest-blocked', status: 'executed'});
      return result.chestBlock;
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    runtime.registerCleanupHook(async () => {
      const cleared = await runtime.adminSim('SPAWN_ENEMY', {clear: true}).catch(() => null);
      // Leftover chest blocks the next case's join (`joinPoliceBlock`). Claim
      // after the S4 assertion so each spec stays independently runnable.
      const status = await runtime.readStatus().catch(() => null);
      if (status?.player?.identity === 'police') {
        const ended = await endDutyThroughDesk(runtime).catch(() => ({ok: false}));
        if (!ended.ok) return {ok: false, reason: ended.reason ?? 'cleanup-end-duty-failed'};
      }
      const claimed = await claimPendingSalary(runtime).catch(() => ({ok: false}));
      const ok = cleared?.ok === true && claimed?.ok === true;
      return {ok, reason: ok ? null : (cleared?.ok === true ? claimed?.reason : 'gm-ai-clear-failed')};
    });
    await runtime.finalize();
  }
});
