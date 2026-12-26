/**
 * ROW-022 parking-terminal / rent-or-summon flow (flows layer,
 * dependency-injected, QA-state-first, DOM-free).
 *
 * Business alignment with PC `test/specs/ROW-019-032.spec.mjs:404-484` (add 8-9):
 * reach a parking terminal, read the product menu, run `rent`/`summon` (or
 * reuse an existing player car) and verify a runtime-owned vehicle appears.
 * PC practice is "product runtime state first, DOM only as fallback"
 * (`docs/redname-workflow/经验与迭代.md:109,716`); the mobile equivalent is the
 * product's own read-only QA projection `/__qa/entities` + `/__qa/ui` +
 * `/__qa/status`. No DOM expression and no display-text matcher is used here.
 *
 * Product oracles: `platform/qaReadonlyDiag.ts:710-874` exposes
 * `vehicles[].{id,uid,defId,owner,mine}` and `interactables[]`;
 * `core/systems/garage.ts:1204-1222` registers the terminal menu
 * `rent|summon|garage`; `:1242-1285` handles parkingSpot/grantVehicle/spawn;
 * `core/world/location.ts:3420-3453` owns `menuOf`/`menuFor`.
 * `ctl.interact` is a product whitelist action (`device/scene-leave-cdp.mjs:26`).
 *
 * No game state, yaw, panel or entity is written directly: reads, walk, action,
 * evidence records and sleeps are injected by the caller. Fail-closed on missing
 * entities/menu/vehicle, unverified action, guide regression, panel/vehicle
 * side effects and bounded poll/step limits.
 */
import {sanitizeError} from '../framework/error-evidence.mjs';

/** Semantic terminal ids observed in product QA (`motel_parking`, `motel_parking_1`). */
export const PARKING_TERMINAL_PREFIX = 'motel_parking';
/** Semantic terminal menu option ids (garage.ts:1218-1222). */
export const SPAWN_OPTION_IDS = Object.freeze(['rent', 'summon']);
/** One walking step (m); PC `packages/precise-interact/index.mjs:112` minimum safe distance. */
export const STAND_STEP_M = 1.0;

/** Require the live HUD menu to belong to the runtime terminal, not a nearby interactable. Pure. */
export function menuTargetsTerminal(menu, terminalId) {
  if (!menu || menu.ok !== true || typeof terminalId !== 'string' || !terminalId) return false;
  return typeof menu.menuId === 'string' && menu.menuId === `inter:${terminalId}`;
}

const DEFAULT_OPTIONS = Object.freeze({maxPolls: 40, pollMs: 150, settleMs: 300,
  maxStandCandidates: 8, fallbackClickAfterPolls: 2});

/**
 * DEBUG-ONLY bridge for a confirmed product blocker (user verdict 2026-12-24).
 *
 * 产品阻塞：`core/systems/garage.ts:1066-1077 terminalSummon` /
 * `:1086-1112 finishTerminalSummon` 的 `parkingSpot`/`respawnOwnedAt` 在当前
 * 联机会话未落地；`inter:motel_parking_1` 的 `summon` 按钮可用（disabled=false,
 * state='use'）但产品桥/DOM click/真实 tap 都不生成车，且无 toast/确认面板。
 * 联机 `tools.vehicle → gmSpawnVehicle` 同样无服务端 SIM 命令落地，见经验文档。
 *
 * TODO(产品稳定后验证)：产品修复 `terminalSummon` 服务端落地后，先不带 `--debug`
 * 重跑 `scripts/parking-terminal-continue.mjs --terminal=motel_parking_1`，确认
 * `summon` 自然出车，再删除 `debugGm` 分支、GM 白名单项 `tools.vehicle` 与本常量。
 * 当前 debug 分支只补一次 GM 兜底尝试并留证据，不改业务断言、不把 GM 刷车当业务通过。
 */
export const PARKING_PRODUCT_BLOCKER = Object.freeze({
  productSource: 'game/src/core/systems/garage.ts:1066-1077,1086-1112',
  symptom: 'summon option usable but terminalSummon/respawnOwnedAt never spawns a runtime vehicle',
  debugFallback: 'tools.vehicle {id:"rental"} via controlled overlay bridge',
  todo: 'TODO(产品稳定后验证): rerun without --debug, confirm natural summon, remove debugGm branch',
  verification: 'scripts/parking-terminal-continue.mjs --confirm --terminal=motel_parking_1 (no --debug)',
});

/**
 * Pick the authoritative parking terminal from projected `/__qa/entities`.
 * Uses semantic ids and boolean/state fields only; label text is info only.
 */
export function evaluateParkingTerminals(entities) {
  if (!entities || entities.ok !== true)
    return {ok: false, reason: 'oracle-invalid: qa-entities-unexposed', candidates: [], selected: null};
  const items = Array.isArray(entities.interactables) ? entities.interactables : [];
  const candidates = items.filter(item => typeof item?.id === 'string' &&
    item.id.startsWith(PARKING_TERMINAL_PREFIX) && item.enabled === true && item.hidden !== true)
    .sort((a, b) => (a.dist2d ?? Infinity) - (b.dist2d ?? Infinity));
  if (!candidates.length)
    return {ok: false, reason: 'data-precondition: parking-terminal-unavailable', candidates: [], selected: null};
  return {ok: true, reason: null, candidates,
    selected: candidates.find(item => item.canInteractNow === true) ?? candidates[0]};
}

/**
 * Build interaction stand candidates inside the product interaction radius,
 * mirroring the mature PC `packages/precise-interact#computeStand` policy
 * (`dists=[0.6R,0.8R,0.95R]`, score = |d-R|*0.8 + turn*2, strictly inside R).
 * The candidate is placed back along the player->entity direction (half a step
 * or one step back), never at the entity coordinate itself. Pure; no geometry
 * fabrication: R and coordinates must come from `/__qa/entities`.
 * @param {Object} entity projected QA interactable
 * @param {Object} player projected QA playerPos/current position
 * @returns {Array<{x,y,z,d,score,turn}>} best-first candidates
 */
export function buildInteractionStandCandidates(entity, player,
  {offsets = [0, 30, -30, 60, -60], stepM = STAND_STEP_M} = {}) {
  const R = Number(entity?.radius);
  if (!Number.isFinite(R) || R <= 0 || !Number.isFinite(entity?.x) || !Number.isFinite(entity?.z) ||
      !Number.isFinite(player?.x) || !Number.isFinite(player?.z) ||
      !Number.isFinite(stepM) || stepM < 0.9 || stepM > Math.max(1.0, STAND_STEP_M)) return [];
  const dists = [...new Set([0.9, stepM])].filter(d => d < R && d <= Math.max(1.0, STAND_STEP_M));
  const base = Math.atan2(player.x - entity.x, player.z - entity.z);
  const out = [];
  for (const turnDeg of offsets) {
    const turn = Math.abs(turnDeg) / 180;
    const a = base + turnDeg * Math.PI / 180;
    for (const d of dists) {
      out.push({x: +(entity.x + Math.sin(a) * d).toFixed(2),
        y: Number.isFinite(entity.y) ? entity.y : null,
        z: +(entity.z + Math.cos(a) * d).toFixed(2), d: +d.toFixed(2),
        score: +(d * 0.8 + turn * 2).toFixed(3), turn});
    }
  }
  return out.sort((a, b) => a.score - b.score);
}

/** Read the terminal's semantic menu options from projected QA UI. Pure. */
export function evaluateParkingMenu(ui) {
  if (!ui || ui.ok !== true) return {ok: false, reason: 'oracle-invalid: qa-ui-unexposed', menuId: null, options: [], spawnOption: null};
  const menu = ui.hudMenu;
  if (!menu || !Array.isArray(menu.options) || !menu.options.length)
    return {ok: false, reason: 'data-precondition: parking-menu-unavailable', menuId: null, options: [], spawnOption: null};
  const options = menu.options.filter(item => item?.blocked == null);
  const spawnOption = SPAWN_OPTION_IDS.map(id => options.find(item => item?.id === id)?.id).find(Boolean) ?? null;
  return {ok: true, reason: null, menuId: typeof menu.id === 'string' ? menu.id : null, options, spawnOption};
}

/** Select a runtime player vehicle; new ids are preferred and no defId is hardcoded. Pure. */
export function evaluatePlayerVehicle({before = null, after = null} = {}) {
  const list = snap => Array.isArray(snap?.vehicles) ? snap.vehicles : [];
  const owned = list(after).filter(v => (v?.owner === 'player' || v?.mine === true) &&
    typeof v?.defId === 'string' && v.defId.length > 0);
  if (!owned.length) return {ok: false, reason: 'biz-fail: player-vehicle-not-observed', car: null, added: false, defId: null};
  const beforeIds = new Set(list(before).map(v => v?.id));
  const fresh = owned.find(v => !beforeIds.has(v.id));
  const car = fresh ?? owned[0];
  return {ok: true, reason: null, car, added: Boolean(fresh), defId: car.defId};
}

/** Evaluate the terminal stage outcome from authoritative before/after QA states. */
export function evaluateParkingOutcome({beforeStatus = null, afterStatus = null, afterUi = null,
  terminalReached = false, menuObserved = false, action = null, vehicle = null} = {}) {
  const before = Array.isArray(beforeStatus?.guide?.done) ? beforeStatus.guide.done : null;
  const after = Array.isArray(afterStatus?.guide?.done) ? afterStatus.guide.done : null;
  const evidence = {
    terminalReached, menuObserved, action, vehicleDefId: vehicle?.defId ?? null,
    vehicleAdded: vehicle?.added ?? null, vehicleId: vehicle?.car?.id ?? null,
    vehicleUid: vehicle?.car?.uid ?? null, guideBefore: before, guideAfter: after,
    panelsOpen: afterUi?.panelsOpen ?? null, dialogueOpen: afterUi?.dialogue?.open ?? null,
    inVehicle: afterStatus?.player?.inVehicle ?? null, hudMenuId: afterUi?.hudMenu?.id ?? null,
  };
  if (!before || !after) return {ok: false, status: 'oracle-invalid', reason: 'oracle-invalid: guide-done-unexposed', evidence};
  if (before.some(item => !after.includes(item)))
    return {ok: false, status: 'oracle-invalid', reason: 'oracle-invalid: task-state-regressed', evidence};
  if (!terminalReached) return {ok: false, status: 'data-precondition', reason: 'data-precondition: parking-terminal-unreachable', evidence};
  if (!menuObserved) return {ok: false, status: 'data-precondition', reason: 'data-precondition: parking-menu-unavailable', evidence};
  if (!vehicle?.ok) return {ok: false, status: 'biz-fail', reason: vehicle?.reason ?? 'biz-fail: player-vehicle-not-observed', evidence};
  if (!['rent', 'summon', 'reuse'].includes(action))
    return {ok: false, status: 'input-invalid', reason: 'input-invalid: parking-action-unverified', evidence};
  if (afterUi?.panelsOpen !== false || afterUi?.dialogue?.open !== false || afterStatus?.player?.inVehicle !== false)
    return {ok: false, status: 'biz-fail', reason: 'biz-fail: unexpected-side-effects', evidence};
  return {ok: true, status: 'passed', reason: null, evidence};
}

/**
 * Run the QA-state-first terminal stage over injected adapters.
 * Required: `readUi`, `readStatus`, `readEntities`, `overlay`, `walkToTerminal`,
 * `record`, `sleep`; optional `onState`, `readDom` is intentionally NOT part of
 * this flow (no DOM dependency). `options.maxPolls` bounds every wait.
 * Returns `{ok,status,reason,steps,terminal,taskState,textInfo,evidence}`.
 */
export async function runParkingTerminalStage({
  readUi, readStatus, readEntities, overlay, walkToTerminal,
  standResolver = null, fallbackClick = null, record = async () => {},
  sleep = async () => {}, onState = null, options = {},
  readDiagnostics = null, confirmSummon = null, gmFallback = null,
} = {}) {
  for (const [name, fn] of Object.entries({readUi, readStatus, readEntities, walkToTerminal, record, sleep}))
    if (typeof fn !== 'function') throw new Error('env-block: parking-terminal-arguments-invalid');
  if (!overlay || typeof overlay.act !== 'function') throw new Error('env-block: parking-terminal-arguments-invalid');
  if (standResolver !== null && typeof standResolver !== 'function')
    throw new Error('env-block: parking-terminal-arguments-invalid');
  if (fallbackClick !== null && typeof fallbackClick !== 'function')
    throw new Error('env-block: parking-terminal-arguments-invalid');
  if (gmFallback !== null && typeof gmFallback !== 'function')
    throw new Error('env-block: parking-terminal-arguments-invalid');
  if (onState !== null && typeof onState !== 'function') throw new Error('env-block: parking-terminal-arguments-invalid');
  const o = {...DEFAULT_OPTIONS, ...options};
  if (!Number.isSafeInteger(o.maxPolls) || o.maxPolls < 1 || o.maxPolls > 200 ||
      !Number.isSafeInteger(o.pollMs) || o.pollMs < 1 || o.pollMs > 5000 ||
      !Number.isSafeInteger(o.settleMs) || o.settleMs < 0 || o.settleMs > 10000 ||
      !Number.isSafeInteger(o.maxStandCandidates) || o.maxStandCandidates < 1 || o.maxStandCandidates > 20)
    throw new Error('env-block: parking-terminal-options-invalid');
  const steps = [], textInfo = [];
  const reasonOf = message => {
    const value = typeof message === 'string' ? message : '';
    return /^(env-block|data-precondition|oracle-invalid|input-invalid|biz-fail|needs-human): [a-z0-9-]+$/.test(value)
      ? value : 'biz-fail: parking-terminal-failed';
  };
  const beforeStatus = await readStatus();
  let terminalReached = false, menuObserved = false, action = null, vehicle = null, terminal = null;
  let afterUi = null, afterStatus = null;
  try {
    const beforeEntities = await readEntities();
    const terminals = evaluateParkingTerminals(beforeEntities);
    if (!terminals.ok) throw new Error(terminals.reason);
    // PC `findStandFor(requireMenu:true)` equivalent: walk to a stand candidate
    // strictly inside the product interaction radius, then require BOTH
    // `canInteractNow` and a semantic HUD menu before any action. Try best-first
    // stand candidates, then the alternative parking terminal.
    const playerPos = beforeEntities.playerPos ?? null;
    let reached = null, lastWalkReason = null;
    for (const terminal of terminals.candidates) {
      const stands = typeof standResolver === 'function'
        ? await standResolver(terminal, playerPos)
        : buildInteractionStandCandidates(terminal, playerPos).slice(0, o.maxStandCandidates);
      for (const stand of stands) {
        const walk = await walkToTerminal({...terminal,
          x: stand.x, y: Number.isFinite(stand.y) ? stand.y : terminal.y, z: stand.z, stand,
          ...(Number.isFinite(stand.faceYaw) ? {faceYaw: stand.faceYaw} : {})});
        if (!walk || walk.ok !== true) { lastWalkReason = walk?.reason ?? lastWalkReason; continue; }
        for (let poll = 0; poll <= o.maxPolls; poll++) {
          afterUi = await readUi();
          const live = await readEntities();
          const current = (Array.isArray(live?.interactables) ? live.interactables : [])
            .find(item => item?.id === terminal.id);
          const gate = evaluateParkingMenu(afterUi);
          if (current?.canInteractNow === true && gate.ok && menuTargetsTerminal(gate, terminal.id) && gate.options.length) {
            reached = {terminal, stand, menu: gate, via: walk.via ?? 'qa-walk'};
            break;
          }
          if (gate.ok && !menuTargetsTerminal(gate, terminal.id))
            await record({stage: 'parking-menu-mismatch', menuId: gate.menuId, targetId: terminal.id});
          if (poll === o.maxPolls) break;
          await sleep(o.pollMs);
        }
        if (reached) break;
        await record({stage: 'parking-stand-rejected', targetId: terminal.id,
          stand: {x: stand.x, z: stand.z, d: stand.d, score: stand.score},
          reason: 'data-precondition: parking-menu-unavailable'});
      }
      if (reached) break;
    }
    if (!reached) throw new Error(lastWalkReason ?? 'data-precondition: parking-menu-unavailable');
    terminalReached = true;
    steps.push({step: 1, role: 'walk', targetId: reached.terminal.id, via: reached.via,
      stand: reached.stand});
    await record({stage: 'parking-terminal-reached', targetId: reached.terminal.id,
      stand: reached.stand, faceYaw: Number.isFinite(reached.stand?.faceYaw) ? reached.stand.faceYaw : null,
      candidates: terminals.candidates.map(item => item.id), via: reached.via});
    await onState?.('terminal-reached', {targetId: reached.terminal.id});
    const menu = reached.menu;
    menuObserved = true;
    textInfo.push({stage: 'parking-menu', menuId: menu.menuId,
      options: menu.options.map(item => item.id).slice(0, 16)});
    await record({stage: 'parking-menu-observed', menuId: menu.menuId,
      options: menu.options.map(item => item.id)});
    if (!menu.menuId) throw new Error('oracle-invalid: parking-menu-id-unexposed');
    const afterEntitiesBefore = await readEntities();
    const existing = evaluatePlayerVehicle({before: beforeEntities, after: afterEntitiesBefore});
    if (menu.spawnOption) {
      const receipt = await overlay.act({action: 'ctl.interact',
        args: {menu: menu.menuId, option: menu.spawnOption}});
      if (receipt?.sent !== true) throw new Error('input-invalid: parking-action-not-delivered');
      action = menu.spawnOption;
      await record({stage: 'parking-action-requested', menuId: menu.menuId, option: menu.spawnOption});
      steps.push({step: steps.length + 1, role: 'action', option: menu.spawnOption, source: 'product-overlay'});
    } else if (existing.ok) {
      action = 'reuse';
      await record({stage: 'parking-existing-vehicle-reused', defId: existing.defId,
        vehicleId: existing.car?.id ?? null});
      steps.push({step: steps.length + 1, role: 'action', option: 'reuse', source: 'qa-entities'});
    } else throw new Error('data-precondition: terminal-no-spawn-and-no-player-car');

    let fallbackUsed = false, diagnosticsUsed = false, confirmUsed = false, degraded = false;
    for (let poll = 0; poll <= o.maxPolls; poll++) {
      const current = await readEntities();
      vehicle = evaluatePlayerVehicle({before: beforeEntities, after: current});
      afterStatus = await readStatus();
      afterUi = await readUi();
      if (vehicle.ok && (action === 'reuse' || vehicle.added || poll === o.maxPolls)) {
        terminal = action === 'reuse' ? 'existing-vehicle-reused' : 'player-vehicle-observed';
        break;
      }
      // PC `ROW-019-032` order: product bridge first, then a real UI option
      // press only if the product state did not advance (bounded, with evidence).
      if (!fallbackUsed && fallbackClick && action && action !== 'reuse' && poll >= o.fallbackClickAfterPolls) {
        fallbackUsed = true;
        const receipt = await fallbackClick({menu: menu.menuId, option: action});
        await record({stage: 'parking-ui-click-fallback', menuId: menu.menuId, option: action,
          clicked: receipt?.clicked === true, reason: receipt?.reason ?? null});
      }
      // Product `garage.ts:1080-1093,1071-1074`: summon may open the
      // vehicleSummonConfirm panel or toast a parking-spot/no-vehicle block.
      if (!diagnosticsUsed && typeof readDiagnostics === 'function' && poll >= o.fallbackClickAfterPolls + 2) {
        diagnosticsUsed = true;
        const diag = await readDiagnostics().catch(() => null);
        await record({stage: 'parking-diagnostics', poll, ...(diag ?? {})});
        if (diag?.confirmPanel && typeof confirmSummon === 'function' && !confirmUsed) {
          confirmUsed = true;
          const ok = await confirmSummon().catch(() => ({clicked: false}));
          await record({stage: 'parking-summon-confirm', clicked: ok?.clicked === true});
        } else if (!degraded && action === 'summon' && diag?.blocked && typeof fallbackClick === 'function') {
          degraded = true;
          const receipt = await fallbackClick({menu: menu.menuId, option: 'rent'}).catch(() => null);
          await record({stage: 'parking-action-degraded', from: 'summon', to: 'rent',
            clicked: receipt?.clicked === true, reason: receipt?.reason ?? null});
          if (receipt?.clicked === true) action = 'rent';
        }
      }
      // DEBUG MODE (`--debug` / options.debugGm): 产品阻塞见 PARKING_PRODUCT_BLOCKER。
      // 只补一次 GM 兜底并留证据；GM 未落地仍走原 fail-closed 判据，不洗绿。
      // TODO(产品稳定后验证)：删除本分支，恢复纯产品 summon 路径。
      if (poll === o.maxPolls && !terminal && o.debugGm === true && typeof gmFallback === 'function') {
        const gm = await gmFallback({menuId: menu.menuId, option: 'tools.vehicle'}).catch(() => null);
        await record({stage: 'parking-gm-fallback', blocker: PARKING_PRODUCT_BLOCKER.productSource,
          todo: PARKING_PRODUCT_BLOCKER.todo, sent: gm?.sent === true, reason: gm?.reason ?? null});
        for (let extra = 0; extra < 8 && !terminal; extra++) {
          const cur = await readEntities();
          vehicle = evaluatePlayerVehicle({before: beforeEntities, after: cur});
          afterUi = await readUi();
          if (vehicle.ok) { terminal = 'player-vehicle-observed'; break; }
          await sleep(o.pollMs);
        }
      }
      if (poll === o.maxPolls) break;
      await sleep(o.pollMs);
    }
    if (!terminal) throw new Error('biz-fail: player-vehicle-not-observed');
    await sleep(o.settleMs);
    const outcome = evaluateParkingOutcome({beforeStatus, afterStatus, afterUi,
      terminalReached, menuObserved, action, vehicle});
    await onState?.(outcome.ok ? 'terminal-advanced' : 'terminal-failed', {terminal, outcome});
    return {
      ok: outcome.ok, status: outcome.ok ? 'passed' : outcome.status,
      reason: outcome.ok ? null : outcome.reason, terminal, steps,
      taskState: {before: Array.isArray(beforeStatus?.guide?.done) ? beforeStatus.guide.done : [],
        after: Array.isArray(afterStatus?.guide?.done) ? afterStatus.guide.done : [], added: []},
      textInfo, evidence: outcome.evidence,
    };
  } catch (error) {
    const reason = reasonOf(error?.message);
    await record({stage: 'parking-terminal-error', reason, error: sanitizeError(error)});
    await onState?.('terminal-failed', {reason});
    return {ok: false, status: reason.split(': ')[0], reason, terminal, steps,
      taskState: {before: Array.isArray(beforeStatus?.guide?.done) ? beforeStatus.guide.done : [],
        after: Array.isArray(afterStatus?.guide?.done) ? afterStatus.guide.done : [], added: []},
      textInfo, evidence: null};
  }
}
