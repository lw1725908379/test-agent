/**
 * Shared driver for Android RN-065..RN-069 (module 11 帮派与领地).
 *
 * Each spec owns only its business steps. This driver owns city entry, GM
 * wallet setup, debug-resume `runStep` wrapping, screenshots and finalize.
 * Missing 3-member / bid-window / live-war preconditions fail closed with
 * product file:line evidence; they are never skipped as passed.
 */

import {createCityCaseRuntime} from './city-case-runtime.mjs';
import {buildContractDisplay} from './frontend-display.mjs';
import {runOpenAreaTp} from './open-area-tp.mjs';
import {gangIo, prepareGangWallet, readGangSnapshot} from './gang-land.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Chinese display rows from verified gates only. */
export function describeGangDisplay(result, steps = []) {
  const gates = result?.gates || {};
  const blocked = ['env-block', 'oracle-invalid'].includes(result?.status) ? 'blocked' : 'failed';
  return steps.map(step => {
    const missing = (step.gates ?? []).filter(key => gates[key] !== 'verified');
    return missing.length
      ? {status: blocked, message: `业务校验未完成（${missing.join('、')}${result?.reason ? `；${String(result.reason).slice(0, 80)}` : ''}）`}
      : {status: 'passed', message: step.pass ?? '产品状态与业务判据已验证'};
  });
}

/**
 * Run one gang spec. `config.steps` is `[{id,name,run}]`.
 * `config.setupWallet` (default true) GM-opens bank and tops up deposit.
 */
export async function runGangCase(info, config) {
  const {
    doc, caseId, name, module = '11 帮派与领地', scope, gateExpectations, assertionGates,
    shotNames, steps = [], displaySteps = [], setupWallet = true,
  } = config;
  const displayBuilder = (contract, result) => buildContractDisplay(contract, result,
    r => describeGangDisplay(r, displaySteps));
  const runtime = createCityCaseRuntime({
    caseId, name, module, scope, info, contract: doc, gateExpectations,
    assertionGates, shotNames, displayBuilder,
  });
  const result = runtime.result;
  result.gang = {oracle: 'pending', setup: null};
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();
    const io = gangIo(runtime);

    await runtime.runStep('S1', 'city-entry-on-foot', async () => {
      await runtime.dismissHintCards();
      const onFoot = await runOpenAreaTp({
        readStatus: () => runtime.readStatus(), readEntities: () => runtime.readEntities(),
        teleport: point => runtime.teleport(point), readUi: () => runtime.readUi(),
        readDom: () => runtime.readSceneDom(), expectedScene: 'roam',
        onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
      });
      if (!onFoot.ok) throw new Error(`${onFoot.status}: ${onFoot.reason}`);
      runtime.setGate('onFoot', 'verified');
      return {ok: true, candidate: onFoot.candidate ?? null};
    });

    if (setupWallet) {
      await runtime.runStep('S2', 'wallet-setup', async () => {
        const setup = await prepareGangWallet(io);
        result.gang.setup = setup;
        if (!setup.ok) throw new Error(`data-precondition: ${setup.reason}`);
        runtime.setGate('setup', 'verified');
        return {ok: true, applied: setup.applied, deposit: setup.snapshot?.deposit ?? null};
      });
    }

    for (const step of steps) {
      await runtime.runStep(step.id, step.name, () => step.run({io, runtime, result, readGangSnapshot, sleep}));
    }
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    await runtime.finalize();
  }
  return result;
}
