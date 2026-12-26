/*
 * RN-041 Android：真人警察铐住罪犯后，罪犯先出价、警察拒绝一次、再次出价后警察接受；
 * 拒绝不扣款且保持被铐，接受后从罪犯银行存款扣款并放人，警察获得对应收入。
 *
 * 单账号口径（与 PC ROW-224 一致）：Android 只有一个真人端，因此两段真实执行：
 *   A 段（警察端）：铐住红名 AI → 产品自动弹出 bribeOffer（`human.ts:206-209`）→
 *        真实触控拒绝（AI 报价的拒绝是本地面板关闭，`ui-mobile/panels/police.ts:304-310`）
 *        → 目标仍被铐 → 重开报价并接受，核对收入增加；
 *   B 段（罪犯端）：GM 把本账号切 criminal，产品投降后由 AI 巡警上铐，真实触控逮捕令出价；
 *        AI 按 `bribeDemand` 拒收则加价重试，接受后确认结算屏放人，并核对存款减少。
 * 双真人同帧对账记 limitation（PC 同口径），不伪造第二真人端。
 *
 * 产品源码（只读 D:/codes/redname）：
 * - 行贿规则 `core/systems/police/custodyState.ts:164-207` arrestView/nextBribeMin/bribeBlock：
 *   仅 bankOpen+deposit；整档 step 或押上全部存款；被拒后必须加价。
 * - 警察处理 `police/index.ts:2657-2688` police_cuffed option id=bribe（仅主办警员可见），
 *   done → openBribeOffers；面板 `ui-components/mobile/police/bribe-offer-list/card.ts:169`
 *   data-rn-component="bribe-offer" + `[data-bribe-action="accept"|"reject"]`。
 * - 成交 `police/human.ts:594-605` finishBribe：先解铐并显示结算，确认后离城；
 *   拒绝 `human.ts:366-379` refuseBribe：记录 rejected、重新打开逮捕令。
 *
 * 前置构造（GM 仅 setup）：A 段 SPAWN_ENEMY camper + 产品喊话投降 + 真实上铐；
 * B 段 identity=criminal + SPAWN_ENEMY police + AI 上铐。银行开户/存款为账号级前置，
 * 不足时按 data-precondition 记录（不伪造扣款）。
 * 清理：SPAWN_ENEMY clear、身份按基线恢复。
 * 断点：S1 执勤、S2 A 段上铐、S3 A 段拒绝、S4 B 段出价与接受、S5 对账。
 * 结果含中文业务 frontendDisplay（由 assert.json 合同与 displayBuilder 派生），不伪造通过。
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {runOpenAreaTp} from '../flows/open-area-tp.mjs';
import {selectLiveInteractables} from '../flows/live-interact-stage.mjs';
import {
  acceptBotBribe, confirmBribeExit, cuffLiveTarget, ensureBribeFunds, joinDutyThroughDesk,
  readWalletSnapshot, rejectBribeOffer, sampleDutyEarnings, spawnSurrenderedTarget,
  submitArrestBribe, waitAiArrest, waitBribeAccepted, walkToPoliceDesk,
} from '../flows/police-desk-stage.mjs';
import {evaluateDepositDebit, nextBribeAmount} from '../flows/police-desk.mjs';
const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-041.assert.json'), 'utf8'));
const CASE_ID = 'RN-041';
const SHOTS = ['01-cop-cuff.png', '02-cop-reject.png', '03-robber-bribe.png', '04-cop-income.png'];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', copDuty: 'verified', copCuff: 'verified', copReject: 'verified', copAccept: 'verified',
  robberCuffed: 'verified', robberBribe: 'verified', bankDebited: 'verified',
  cleanup: 'verified', screenshots: 'verified',
});

function describeDisplay(result) {
  const g = result.gates || {};
  const bad = String(result.reason || '').slice(0, 100);
  const state = ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed';
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status: state, message: `${fail}${bad ? `（${bad}）` : ''}`};
  return [
    step(g.copDuty === 'verified' && g.copCuff === 'verified', '警察端已铐住红名目标', '警察端上铐前置未完成'),
    step(g.copReject === 'verified', '拒绝行贿后目标仍被铐', '警察端拒绝行贿未验证'),
    step(g.copAccept === 'verified', '警察端收下行贿并核对收入', '警察端受贿收入未验证'),
    step(g.robberCuffed === 'verified' && g.robberBribe === 'verified', '罪犯端再次出价并被接受', '罪犯端行贿未验证'),
    step(g.bankDebited === 'verified', '接受后从罪犯银行存款扣款并放人', '扣款或放人未验证'),
  ];
}
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

test('RN-041 被铐罪犯行贿：警察先拒绝再接受', async ({}, info) => {
  test.setTimeout(900_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '被铐罪犯行贿与警察处理', module: '07 警察执勤与执法',
    scope: 'police-custody-bribe-reject-then-accept', info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'copReject'], ['A2', 'robberBribe'], ['A3', 'bankDebited'], ['A4', 'copAccept']],
    shotNames: SHOTS, displayBuilder,
  });
  const result = runtime.result;
  const gm = {spawned: false};
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    await runtime.runStep('S1', 'cop-on-duty', async () => {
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
      const baseline = await sampleDutyEarnings(runtime);
      result.copEarningsBaseline = baseline;
      if (!baseline.ok) throw new Error(`${baseline.status}: ${baseline.reason}`);
      if (!Number.isSafeInteger(baseline.earnings)) throw new Error('oracle-invalid: duty-earnings-baseline-unavailable');
      result.copEarningsBefore = baseline.earnings;
      runtime.setGate('copDuty', 'verified');
      runtime.setStep('S1', {id: 'S1', name: 'cop-on-duty', status: 'executed'});
      return {identity: 'police'};
    });

    await runtime.runStep('S2', 'cop-cuff-target', async () => {
      const spawned = await spawnSurrenderedTarget(runtime);
      gm.spawned = true;
      if (!spawned.ok) throw new Error(`data-precondition: ${spawned.reason}`);
      const cuff = await cuffLiveTarget(runtime);
      if (!cuff.ok) throw new Error(`${cuff.status}: ${cuff.reason}`);
      result.copCuff = {targetId: spawned.target.id, cuffedId: cuff.cuffed.id};
      runtime.setGate('copCuff', 'verified');
      await runtime.takeScreenshot(SHOTS[0], 'S2:cop-cuff', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S2', {id: 'S2', name: 'cop-cuffed', status: 'executed'});
      return result.copCuff;
    });

    await runtime.runStep('S3', 'cop-reject-offer', async () => {
      const rejected = await rejectBribeOffer(runtime);
      if (!rejected.ok) throw new Error(`${rejected.status}: ${rejected.reason}`);
      const stillCuffed = selectLiveInteractables(
        await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=64&kind=police_cuffed'),
        {kinds: ['police_cuffed'], max: 4})[0] ?? null;
      if (!stillCuffed) throw new Error('biz-fail: target-released-after-reject');
      result.copReject = {offerId: rejected.offerId, stillCuffed: true};
      runtime.setGate('copReject', 'verified');
      await runtime.takeScreenshot(SHOTS[1], 'S3:cop-reject', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S3', {id: 'S3', name: 'cop-rejected-offer', status: 'executed'});
      return result.copReject;
    });

    await runtime.runStep('S3B', 'cop-accept-offer', async () => {
      const accepted = await acceptBotBribe(runtime, {targetId: result.copCuff.cuffedId});
      if (!accepted.ok) throw new Error(`${accepted.status}: ${accepted.reason}`);
      const walked = await walkToPoliceDesk(runtime);
      if (!walked.ok) throw new Error(`${walked.status}: ${walked.reason}`);
      const income = await sampleDutyEarnings(runtime, {requireReuse: true, onRead: async ({earnings}) => {
        if (!Number.isSafeInteger(earnings)) throw new Error('oracle-invalid: duty-earnings-after-unavailable');
        const delta = earnings - result.copEarningsBefore;
        if (delta !== accepted.amount) throw new Error(`biz-fail: bribe-income-mismatch-${delta}-${accepted.amount}`);
        result.copAccept = {targetId: accepted.targetId, amount: accepted.amount, earningsBefore: result.copEarningsBefore, earningsAfter: earnings};
        runtime.setGate('copAccept', 'verified');
        await runtime.takeScreenshot(SHOTS[3], 'S3B:cop-income', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      }});
      if (!income.ok) throw new Error(`${income.status}: ${income.reason}`);
      runtime.setStep('S3B', {id: 'S3B', name: 'cop-accepted-offer', status: 'executed'});
      return result.copAccept;
    });

    await runtime.runStep('S4', 'robber-bribe-accepted', async () => {
      // Hand the cuff over to an AI officer so the single device can act as the robber.
      await runtime.adminSim('SPAWN_ENEMY', {clear: true}).catch(() => null);
      const identity = await runtime.setIdentity('criminal');
      const criminal = await runtime.waitIdentity('criminal', {timeoutMs: 8000});
      if (identity?.ok !== true || !criminal.ok) throw new Error('data-precondition: robber-identity-not-confirmed');
      const funds = await ensureBribeFunds(runtime, {minDeposit: 100_000});
      if (!funds.ok) throw new Error(`${funds.status}: ${funds.reason}`);
      result.bribeFunds = {deposit: funds.wallet.deposit, via: funds.wallet.via, granted: funds.granted === true};
      const arrested = await waitAiArrest(runtime, {timeoutMs: 30_000});
      if (!arrested.ok) throw new Error(`${arrested.status}: ${arrested.reason}`);
      runtime.setGate('robberCuffed', 'verified');
      await runtime.takeScreenshot(SHOTS[2], 'S4:robber-cuffed', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      const walletBefore = await readWalletSnapshot(runtime);
      let amount = 10_000;
      let accepted = false;
      const attempts = [];
      for (let i = 0; i < 4 && !accepted; i += 1) {
        const bribe = await submitArrestBribe(runtime, {amount});
        if (!bribe.ok) throw new Error(`${bribe.status}: ${bribe.reason}`);
        const outcome = await waitBribeAccepted(runtime, {timeoutMs: 8000});
        attempts.push({amount, via: bribe.via, released: outcome.ok === true, reason: outcome.reason ?? null});
        if (outcome.ok === true) { accepted = true; break; }
        const raised = nextBribeAmount(amount);
        if (!raised) break;
        amount = raised;
        await new Promise(resolve => setTimeout(resolve, 3200));
      }
      result.robberOffer = {attempts, accepted};
      if (!accepted) throw new Error('biz-fail: bribe-not-accepted-or-not-released');
      const walletAfter = await readWalletSnapshot(runtime);
      result.wallet = {before: walletBefore, after: walletAfter};
      const exited = await confirmBribeExit(runtime);
      result.bribeExit = exited;
      runtime.setGate('robberBribe', 'verified');
      runtime.setStep('S4', {id: 'S4', name: 'robber-bribe-released', status: 'executed'});
      return {released: true};
    });

    await runtime.runStep('S5', 'bank-debit-reconcile', async () => {
      const status = await runtime.readStatus();
      if (status?.ok !== true || status.player?.cuffed !== false) {
        throw new Error(status?.ok === true ? 'biz-fail: still-cuffed-after-accepted-bribe' : 'oracle-invalid: cuffed-unexposed');
      }
      if (result.bribeExit?.ok !== true) throw new Error('oracle-invalid: bribe-exit-unconfirmed');
      const debit = evaluateDepositDebit({
        depositBefore: result.wallet?.before?.deposit, depositAfter: result.wallet?.after?.deposit,
      });
      if (!debit.ok) throw new Error(`${debit.status}: ${debit.reason}`);
      result.bankDebit = {released: true, depositReadable: true, debit: debit.debit,
        receipt: 'bribe-departure-confirmed'};
      runtime.setGate('bankDebited', 'verified');
      runtime.setStep('S5', {id: 'S5', name: 'released-after-accept', status: 'executed'});
      return result.bankDebit;
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    runtime.registerCleanupHook(async () => {
      const cleared = await runtime.adminSim('SPAWN_ENEMY', {clear: true}).catch(() => null);
      return {ok: cleared?.ok === true, reason: cleared?.ok === true ? null : 'gm-ai-clear-failed'};
    });
    await runtime.finalize();
  }
});
