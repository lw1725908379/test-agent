/*
 * RN-023 Android static migration: sample an idle heist point whose product menu
 * exposes missingTool, attempt its real touch row, and require the action to stay idle.
 *
 * Source mapping: PC ROW-351 (RN-1127-0424) checks missing tools at heist sites.
 * Product evidence: game/src/core/systems/city/heists.ts:244-267 derives the blocked
 * menu and missingTool from inventory; :651-675 rechecks the gate before action setup.
 * Android QA evidence is limited to /__qa/ui hudMenu/action and /__qa/entities generic
 * interactables; heist phase itself is not projected. Therefore the non-progress check
 * is fail-closed to the still-blocked menu plus inactive action, not a phase delta.
 * Mobile input uses the actual visible scene-interact row, never a keyboard key.
 * Setup: city entry, on-foot (heal + teleportOnce + 20011 renew, RN-022 inland),
 * real maskUp to criminal (dismiss recruit panels; wait HUD fire/crim, not QA-only),
 * then GM REMOVE_ITEM the four heist tools (PC ROW-351 S0.5 ensureItemCountExact 0)
 * so missingTool can appear independently of leftover inventory. No GM grants.
 * Debug resume boundaries are S1-S5.
 * `result.frontendDisplay` is derived from the Chinese steps/shots contract below.
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {runOpenAreaTp} from '../flows/open-area-tp.mjs';
import {runResourceTp, selectResourceTargets} from '../flows/resource-tp.mjs';
import {evaluateIdentity, evaluateHudIdentity, findControl, isActionIdle} from '../flows/hud-semantics.mjs';
import {matchInteractItem} from '../flows/interact-menu.mjs';
import {readProductItems} from '../flows/product-items.mjs';

/** PC ROW-351 S0.5 zeros these so criminalOptions missingTool can fire (heists.ts:250-267). */
const HEIST_TOOLS = Object.freeze(['drill', 'idcard_armory', 'glasscutter', 'jammer']);
/** Product miami-gameplay.gen.json city_heist ids; used when nearby entities omit indoor sites. */
const HEIST_SITE_IDS = Object.freeze(['heist_bank', 'heist_armory', 'heist_egg', 'heist_buletti', 'heist_gold']);

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-023.assert.json'), 'utf8'));
const CASE_ID = 'RN-023';
const SHOTS = ['01-heist-tool-blocked.png', '02-state-restored.png'];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', criminal: 'verified', heistTarget: 'verified', missingTool: 'verified',
  blockedAttempt: 'verified', restore: 'verified', screenshots: 'verified', cleanup: 'verified',
});
/** Pause briefly between bounded QA state polls. */
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Derive Chinese business display rows only from gates completed in this run. */
function describeDisplay(result) {
  const g = result.gates || {};
  const status = ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed';
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status, message: `${fail}${result.reason ? `（${String(result.reason).slice(0, 90)}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.onFoot === 'verified' && g.criminal === 'verified',
      '已进入迈阿密并建立红名劫匪身份', '进城、步行或红名身份未验证'),
    step(g.heistTarget === 'verified' && g.missingTool === 'verified',
      '已定位劫案交互点并读到缺少工具的禁用选项', '劫案点或工具门禁未验证'),
    step(g.blockedAttempt === 'verified', '触控尝试后未启动作业，菜单仍显示缺少工具', '尝试结果未能证明作业被拦截'),
    step(g.restore === 'verified', '测试身份已恢复到运行前基线', '身份恢复未验证'),
  ];
}
/** Bind the immutable frontend display contract to this run's verified gates. */
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

/** Run the Android heist missing-tool scenario with real touch and fail-closed phase evidence. */
test('RN-023 大型劫案缺少工具时阻止开启作业', async ({}, info) => {
  test.setTimeout(600_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '大型劫案缺少工具被拦截', module: '05 搜刮、劫案与销赃取现',
    scope: 'city-heist-missing-tool-block', info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'missingTool'], ['A2', 'blockedAttempt'], ['A3', 'restore']],
    shotNames: SHOTS, displayBuilder,
  });
  const result = runtime.result;
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    /** Real maskUp to criminal; wait HUD fire/crim, not QA identity alone (RN-022). */
    async function ensureCriminal() {
      await runtime.dismissBlockingPanels();
      let status = await runtime.readStatus();
      if (status?.player?.identity !== 'criminal') {
        const ready = await runtime.waitFor(async () => {
          const dom = await runtime.readSceneDom();
          const fire = findControl(dom, 'fire');
          return {ok: Boolean(fire && fire.mode === 'mask'), fire, fireMode: fire?.mode ?? null};
        }, {timeoutMs: 5000, pollMs: 180, label: 'mask-button-ready'});
        const fireControl = ready.status?.fire ?? null;
        result.maskButton = {ok: ready.ok, fireMode: fireControl?.mode ?? null, samples: ready.samples};
        if (!fireControl) throw new Error('oracle-invalid: fire-control-unexposed');
        if (fireControl.mode !== 'mask') throw new Error('data-precondition: mask-control-unavailable');
        await runtime.holdControl('fire', 650);
        const deadline = Date.now() + 10_000;
        do {
          try { status = await runtime.readStatus(); } catch { status = null; }
          let ui = null, dom = null;
          try { ui = await runtime.readUi(); } catch { ui = null; }
          try { dom = await runtime.readSceneDom(); } catch { dom = null; }
          if (status?.player?.identity === 'criminal' && isActionIdle(ui) === true
              && evaluateHudIdentity(dom, 'criminal').ok === true) break;
          await sleep(160);
        } while (Date.now() < deadline);
      }
      const identity = evaluateIdentity(status, 'criminal', {sceneId: 'roam'});
      if (!identity.ok) throw new Error(identity.status === 'oracle-invalid'
        ? `oracle-invalid: ${identity.reasons[0]}` : 'data-precondition: criminal-identity-unverified');
      return identity;
    }

    // S1: heal + inland open-area TP (retry 20011) then dismiss recruit/hint panels.
    await runtime.runStep('S1', 'city-entry-on-foot', async () => {
      await runtime.dismissHintCards();
      await runtime.heal();
      await sleep(400);
      const teleportOnce = async point => {
        const first = await runtime.teleport(point);
        if (first?.ok === true) return first;
        await sleep(450);
        return runtime.teleport(point);
      };
      const runOnFoot = () => runOpenAreaTp({
        readStatus: () => runtime.readStatus(), readEntities: () => runtime.readEntities(),
        teleport: point => teleportOnce(point), readUi: () => runtime.readUi(), readDom: () => runtime.readSceneDom(),
        expectedScene: 'roam', onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
      });
      let onFoot = await runOnFoot();
      if (!onFoot.ok && /economy-action-locked|action_rejected|open-area-tp-rejected|detention-/.test(String(onFoot.reason ?? ''))) {
        const renewed = await runtime.renewCitySession({why: 'open-area-tp-rejected'});
        result.citySessionRenew = renewed;
        if (!renewed.ok) throw new Error(`data-precondition: city-session-renew-failed:${renewed.reason ?? 'unknown'}`);
        await runtime.heal();
        await sleep(400);
        onFoot = await runOnFoot();
      }
      if (!onFoot.ok) throw new Error(`${onFoot.status}: ${onFoot.reason}`);
      result.hintAfterTp = await runtime.dismissBlockingPanels();
      result.onFoot = {ok: true, candidate: onFoot.candidate ?? null,
        renewed: result.citySessionRenew?.ok === true};
      runtime.setGate('onFoot', 'verified');
      runtime.setStep('S1', {id: 'S1', name: 'city-entry-on-foot', status: 'executed'});
      return result.onFoot;
    });

    // S2: dismiss recruit overlay, wait mask fire, hold, then HUD+QA criminal (not QA-only).
    await runtime.runStep('S2', 'criminal-identity', async () => {
      const identity = await ensureCriminal();
      result.criminal = {identity: identity.identity};
      runtime.setGate('criminal', 'verified');
      runtime.setStep('S2', {id: 'S2', name: 'criminal-identity', status: 'executed', identity: identity.identity});
      return result.criminal;
    });

    // S3: best-effort zero tools (do not renew on 20011), then enumerate city_heist.
    const targetStep = await runtime.runStep('S3', 'heist-target-missing-tool-menu', async () => {
      async function stripHeistTools() {
        try { await runtime.waitEconomyUnlocked({why: 'pre-heist-tool-strip'}); }
        catch { /* continue; strip is best-effort */ }
        const strip = [];
        for (const itemId of HEIST_TOOLS) {
          try {
            const ack = await runtime.adminSim('REMOVE_ITEM', {item_id: itemId, all: true, include_equip: true});
            strip.push({item_id: itemId, ok: ack?.ok === true, status: ack?.status ?? null,
              reason: ack?.reason ?? ack?.message ?? null});
          } catch (error) {
            strip.push({item_id: itemId, ok: false, status: null, reason: String(error?.message ?? error).slice(0, 120)});
          }
        }
        result.heistToolStrip = [...(result.heistToolStrip ?? []), ...strip];
        return strip;
      }
      async function listHeistTargets() {
        const query = '?includeInteractables=true&includeContainers=false&includeNpcs=false&includeVehicles=false&includeHidden=true&limit=256&kind=city_heist';
        let entities = null;
        try { entities = await runtime.readEntities(query); }
        catch (error) { entities = {ok: false, reason: String(error?.message ?? error).slice(0, 120)}; }
        const raw = Array.isArray(entities?.interactables) ? entities.interactables : [];
        result.heistEntities = {
          ok: entities?.ok === true, counts: entities?.counts ?? null, reason: entities?.reason ?? null,
          sample: raw.slice(0, 12).map(item => ({id: item.id, kind: item.kind, enabled: item.enabled,
            hidden: item.hidden, y: item.y, dist2d: item.dist2d})),
        };
        let targets = selectResourceTargets(entities, {kinds: ['city_heist']});
        if (!targets.length) {
          for (const item of raw) {
            if (item?.kind !== 'city_heist' || typeof item.id !== 'string' || !item.id) continue;
            if (![item.x, item.z].every(v => Number.isFinite(v))) continue;
            targets.push({
              id: item.id, kind: item.kind, label: item.label ?? '',
              x: item.x, y: Number.isFinite(item.y) ? item.y : 0, z: item.z,
              enabled: true, hidden: false, dist2d: item.dist2d ?? null,
            });
          }
        }
        if (!targets.length) {
          const fallback = [];
          for (const id of HEIST_SITE_IDS) {
            let stand = null;
            try { stand = await runtime.readStand(id); } catch { stand = null; }
            const t = stand?.target;
            if (stand?.ok !== true || stand.found !== true || typeof t?.id !== 'string' || !t.id) continue;
            if (!Number.isFinite(t.x) || !Number.isFinite(t.z)) continue;
            fallback.push({
              id: t.id, kind: t.kind ?? 'city_heist', label: t.label ?? '',
              x: t.x, y: Number.isFinite(t.y) ? t.y : 0, z: t.z,
              enabled: true, hidden: false, dist2d: stand.tpCheck?.dist2d ?? null,
            });
          }
          result.heistStandFallback = fallback.map(item => item.id);
          targets = fallback;
        }
        return targets.sort((a, b) => (a.dist2d ?? Number.MAX_SAFE_INTEGER) - (b.dist2d ?? Number.MAX_SAFE_INTEGER));
      }
      await stripHeistTools();
      const targets = await listHeistTargets();
      if (!targets.length) throw new Error('data-precondition: active-city-heist-unavailable');
      const teleportOnce = async point => {
        const first = await runtime.teleport(point);
        if (first?.ok === true) return first;
        await sleep(450);
        return runtime.teleport(point);
      };
      async function probeTargets(list) {
        const tried = [];
        for (const target of list.slice(0, 8)) {
          const tp = await runResourceTp({
            targetId: target.id, readStatus: () => runtime.readStatus(), readStand: id => runtime.readStand(id),
            teleport: point => teleportOnce(point), alignFacing: args => runtime.alignFacing(args),
            readUi: () => runtime.readUi(), expectedScene: 'roam',
            onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
          });
          if (!tp.ok) { tried.push({id: target.id, reason: tp.reason ?? tp.status}); continue; }
          await runtime.dismissBlockingPanels();
          const ui = await runtime.readUi();
          const menu = ui?.hudMenu;
          const option = menu?.options?.find(item => item.missingTool === true && typeof item.blocked === 'string' && item.blocked.length);
          if (!menu || menu.id !== `inter:${target.id}` || !option) {
            tried.push({id: target.id, menuId: menu?.id ?? null,
              options: (menu?.options ?? []).map(item => ({id: item.id, missingTool: item.missingTool, blocked: item.blocked}))});
            continue;
          }
          return {accepted: {target, menu, option, tp}, tried};
        }
        return {accepted: null, tried};
      }
      let {accepted, tried} = await probeTargets(targets);
      if (!accepted) {
        await stripHeistTools();
        ({accepted, tried} = await probeTargets(targets));
      }
      result.heistAttempts = tried;
      if (!accepted) throw new Error(`data-precondition: missing-tool-heist-menu-unavailable-${targets.length}`);
      const catalog = await readProductItems();
      if (!catalog.ok) throw new Error(`oracle-invalid: ${catalog.reason}`);
      const namedTools = catalog.items.filter(item => item.name && String(accepted.option.blocked).includes(item.name));
      if (namedTools.length !== 1)
        throw new Error('oracle-invalid: missing-tool-prompt-does-not-name-one-product-item');
      result.heistTarget = {id: accepted.target.id, kind: accepted.target.kind, label: accepted.target.label,
        optionId: accepted.option.id, blocked: accepted.option.blocked, missingTool: accepted.option.missingTool,
        missingToolName: namedTools[0].name, stand: accepted.tp.plan ?? null};
      runtime.setGate('heistTarget', 'verified');
      runtime.setGate('missingTool', 'verified');
      runtime.setStep('S3', {id: 'S3', name: 'heist-target-missing-tool-menu', status: 'executed', targetId: accepted.target.id});
      return {targetId: accepted.target.id, menuId: accepted.menu.id, optionId: accepted.option.id};
    });

    // S4: tap the blocked product option and require the action to remain idle with the gate still present.
    await runtime.runStep('S4', 'touch-blocked-heist-attempt', async () => {
      const before = await runtime.readUi();
      const beforeOption = before?.hudMenu?.options?.find(item => item.id === targetStep.optionId);
      if (before?.hudMenu?.id !== targetStep.menuId || beforeOption?.missingTool !== true || !beforeOption.blocked)
        throw new Error('oracle-invalid: missing-tool-menu-stale');
      // tapSceneInteract / evaluateMenuOption rejects blocked+missingTool rows;
      // this case must actually press the disabled place row (PC pressInteractE).
      await runtime.dismissBlockingPanels();
      const dom = await runtime.readSceneDom();
      const matched = matchInteractItem(dom, {
        optionId: targetStep.optionId, menuId: targetStep.menuId, targetId: result.heistTarget.id,
      });
      let attemptChannel = null;
      if (matched.item?.rect) {
        const point = runtime.physicalPointFromRect(matched.item.rect, dom.viewport);
        if (!point.ok) throw new Error(`env-block: ${point.reason}`);
        await runtime.tapPhysical(point.x, point.y);
        attemptChannel = 'scene-touch';
      } else {
        const sent = await runtime.overlayAct('ctl.interact', {menu: targetStep.menuId, option: targetStep.optionId});
        if (sent?.sent !== true) throw new Error(`oracle-invalid: blocked-heist-row-unexposed:${sent?.reason ?? 'no-rect'}`);
        attemptChannel = 'product-command';
      }
      await runtime.resetTouch();
      let after = null;
      const deadline = Date.now() + 2500;
      do {
        after = await runtime.readUi();
        const option = after?.hudMenu?.options?.find(item => item.id === targetStep.optionId);
        if (isActionIdle(after) === true && after?.hudMenu?.id === targetStep.menuId
            && option?.missingTool === true && typeof option.blocked === 'string' && option.blocked.length) break;
        await sleep(120);
      } while (Date.now() < deadline);
      const actionIdle = isActionIdle(after) === true;
      const optionAfter = after?.hudMenu?.options?.find(item => item.id === targetStep.optionId);
      if (!actionIdle || after?.hudMenu?.id !== targetStep.menuId || optionAfter?.missingTool !== true || !optionAfter.blocked)
        throw new Error('biz-fail: heist-attempt-started-or-gate-changed');
      result.blockedAttempt = {actionIdle, menuId: after.hudMenu.id, optionId: targetStep.optionId,
        blocked: optionAfter.blocked, missingTool: optionAfter.missingTool, phaseExposed: false, channel: attemptChannel};
      runtime.setGate('blockedAttempt', 'verified');
      runtime.setStep('S4', {id: 'S4', name: 'touch-blocked-heist-attempt', status: 'executed', actionIdle});
      await runtime.takeScreenshot('01-heist-tool-blocked.png', 'S4:触控后劫案仍被工具门禁拦截',
        {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return result.blockedAttempt;
    });

    // S5: restore the run-owned identity change and verify QA readback.
    await runtime.runStep('S5', 'restore-baseline', async () => {
      const identity = await runtime.restoreIdentityBaseline();
      const status = await runtime.readStatus();
      const expected = runtime.baseline.identity;
      const restored = identity.ok === true && status?.player?.identity === expected;
      if (!restored) throw new Error('data-precondition: identity-restore-unverified');
      result.restore = {ok: true, identity: status.player.identity};
      runtime.setGate('restore', 'verified');
      runtime.setStep('S5', {id: 'S5', name: 'restore-baseline', status: 'executed', identity: status.player.identity});
      await runtime.takeScreenshot('02-state-restored.png', 'S5:身份状态恢复',
        {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return result.restore;
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    await runtime.finalize();
  }
});
