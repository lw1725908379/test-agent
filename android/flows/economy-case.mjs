/**
 * Shared driver for Android RN-051..RN-058 economy cases.
 *
 * Development gates (four dimensions, enforced by the structure below and the
 * offline tests in economy-case.test.mjs):
 *  1. Robustness  - authoritative wallet oracle via a fixed, non-DOM product
 *     state projection; missing/invalid oracle fails closed; no translated text,
 *     class, selector or coordinate is used as a business verdict.
 *  2. Stability   - bounded polling replaces fixed sleeps; every GM/setup
 *     action is recorded; identity and HP are restored by the shared runtime;
 *     cleanup hooks run in reverse order before finalize.
 *  3. Flexibility - all device I/O is injected through `economyIo(runtime)`,
 *     so steps and verdicts are pure/stubbable; scenarios declare their own
 *     scene, setup commands, gates, steps and display rows.
 *  4. Independent executability - each spec bootstraps its own lease/QA/Admin,
 *     enters the required scene directly, constructs its own prerequisites via
 *     GM/product interfaces, and never depends on another case's state.
 *
 * Product state: `android/device/product-state.mjs` bounded projection of
 * `game/src/core/state.ts:132-160`; GM setup commands map to
 * `game/server/gamesvr/room.ts:7460-7483` (GM_COMMAND_KIND_*) and are recorded
 * in `result.gmActions`. No product source is modified.
 */
import {createCityCaseRuntime} from './city-case-runtime.mjs';
import {buildContractDisplay} from './frontend-display.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Narrow the runtime surface to an injectable IO object. Steps never reach into
 * runtime internals, which keeps them unit-testable with stubs.
 */
export function economyIo(runtime) {
  return {
    readProductState: () => runtime.readProductState(),
    readStatus: () => runtime.readStatus(),
    readUi: () => runtime.readUi(),
    readEntities: query => runtime.readEntities(query),
    readStand: id => runtime.readStand(id),
    readSceneDom: () => runtime.readSceneDom(),
    economyGm: (command, options) => runtime.economyGm(command, options),
    adminSim: (command, params) => runtime.adminSim(command, params),
    setIdentity: to => runtime.setIdentity(to),
    waitIdentity: (to, options) => runtime.waitIdentity(to, options),
    setIdentityBaseline: () => runtime.setIdentityBaseline(),
    restoreIdentityBaseline: () => runtime.restoreIdentityBaseline(),
    teleport: point => runtime.teleport(point),
    alignFacing: args => runtime.alignFacing(args),
    dismissHintCards: () => runtime.dismissHintCards(),
    dismissBlockingPanels: () => runtime.dismissBlockingPanels(),
    tapSceneInteract: (optionId, options) => runtime.tapSceneInteract(optionId, options),
    holdSceneInteract: (optionId, duration, options) => runtime.holdSceneInteract(optionId, duration, options),
    tapControl: (id, options) => runtime.tapControl(id, options),
    holdControl: (id, duration, options) => runtime.holdControl(id, duration, options),
    overlayAct: (action, args) => runtime.overlayAct(action, args),
    takeScreenshot: (name, label, binding) => runtime.takeScreenshot(name, label, binding),
    setGate: (key, value) => runtime.setGate(key, value),
    setStep: (id, row) => runtime.setStep(id, row),
    recordEvent: event => runtime.recordEvent(event),
    registerCleanupHook: fn => runtime.registerCleanupHook(fn),
    devicePid: runtime.devicePid,
    baseline: runtime.baseline,
  };
}

/** Combine product state + QA status/UI into one bounded, fail-closed snapshot. */
export async function readEconomySnapshot(io) {
  let product = null, status = null, ui = null;
  try { product = await io.readProductState(); } catch { product = {ok: false, reason: 'product-state-threw'}; }
  try { status = await io.readStatus(); } catch { status = null; }
  try { ui = await io.readUi(); } catch { ui = null; }
  const oracle = product?.ok === true && status?.ok === true ? 'verified' : 'oracle-invalid';
  return {ok: oracle === 'verified', oracle, product, status, ui,
    state: product?.ok === true ? product.state : null,
    identity: status?.player?.identity ?? null,
    scene: status?.scene?.locId ?? null};
}

/**
 * Poll the economy oracle until `predicate(snapshot)` returns a truthy verdict.
 * Bounded and injectable; never treats a timeout as success.
 */
export async function waitEconomyState(io, predicate, {timeoutMs = 12000, pollMs = 200, now = Date.now, wait = sleep} = {}) {
  const deadline = now() + timeoutMs;
  let attempts = 0;
  let snapshot = null;
  do {
    snapshot = await readEconomySnapshot(io);
    attempts += 1;
    if (!snapshot.ok) return {ok: false, reason: `oracle-invalid:${snapshot.oracle}`, attempts, snapshot};
    const verdict = predicate(snapshot);
    if (verdict && (verdict === true || verdict.ok === true)) return {ok: true, attempts, snapshot, verdict};
    if (verdict && verdict.failFast === true) return {ok: false, reason: verdict.reason ?? 'predicate-fail-fast', attempts, snapshot};
    await wait(pollMs);
  } while (now() < deadline);
  return {ok: false, reason: 'economy-state-timeout', attempts, snapshot};
}

/**
 * Execute the run's own GM setup commands (setup only, recorded by runtime) and
 * require the wallet oracle to become readable. `commands` is a list of
 * `GM_COMMAND_KIND_*` names accepted by `city-case-runtime.mjs#economyGm`.
 */
export async function prepareEconomySetup(io, commands = [], {timeoutMs = 12000, pollMs = 200, wait = sleep, now = Date.now} = {}) {
  const applied = [];
  for (const command of commands) {
    if (typeof command !== 'string' || !/^GM_COMMAND_KIND_[A-Z_]{2,60}$/.test(command))
      return {ok: false, reason: 'gm-command-invalid', applied};
    let res = null;
    try { res = await io.economyGm(command); } catch (error) {
      return {ok: false, reason: `gm-command-threw:${String(error?.message ?? error).slice(0, 80)}`, applied};
    }
    applied.push({command, ok: res?.ok === true, status: res?.status ?? null, reason: res?.reason ?? null});
    if (res?.ok !== true) return {ok: false, reason: `gm-command-rejected:${command}`, applied};
  }
  const settled = await waitEconomyState(io, () => true, {timeoutMs, pollMs, wait, now});
  return {ok: settled.ok, reason: settled.ok ? null : settled.reason, applied, snapshot: settled.snapshot};
}

/**
 * Derive PC-shaped Chinese business display rows from verified gates only.
 * `steps` is `[{name, gates:[...]}]`; statuses are business states, technical
 * reasons stay in `message`, matching `tools/check-frontend-display.mjs`.
 */
export function describeEconomyDisplay(result, steps = []) {
  const gates = result?.gates || {};
  const failed = ['env-block', 'oracle-invalid'].includes(result?.status) ? 'blocked' : 'failed';
  return steps.map(step => {
    const missing = (step.gates ?? []).filter(key => gates[key] !== 'verified');
    return missing.length
      ? {status: failed, message: `业务校验未完成（${missing.join('、')}${result?.reason ? `；${String(result.reason).slice(0, 80)}` : ''}）`}
      : {status: 'passed', message: '产品状态与业务判据已验证'};
  });
}

/**
 * Run one economy spec. The scenario configuration owns business semantics;
 * this driver owns lifecycle, evidence, and the four gates above.
 * @param {object} info Playwright TestInfo
 * @param {object} config scenario configuration
 */
export async function runEconomyCase(info, config) {
  const {doc, caseId, name, module, scope, gateExpectations, assertionGates, shotNames,
    scene = 'city', steps = [], displaySteps = [], timeoutMs = 600000} = config;
  const displayBuilder = (contract, result) => buildContractDisplay(contract, result,
    r => describeEconomyDisplay(r, displaySteps));
  const runtime = createCityCaseRuntime({
    caseId, name, module, scope, info, contract: doc, gateExpectations,
    assertionGates, shotNames, displayBuilder,
  });
  const result = runtime.result;
  result.economy = {scene, oracle: 'pending', setup: null};
  await runtime.persist();
  try {
    await runtime.bootstrap();
    if (scene === 'motel') await runtime.enterMotelFromShell();
    else await runtime.enterCity();
    const io = economyIo(runtime);
    for (const step of steps) {
      await runtime.runStep(step.id, step.name, () => step.run({io, runtime, result, config}));
    }
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    await runtime.finalize();
  }
  return result;
}
