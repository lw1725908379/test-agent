/*
 * RN-018 Android 原子 spec：直达迈阿密 → 真实长按戴面具成为红名劫匪 → 实时查询撤离区资源点
 *  （exit_west 优先 / exit_east）→ 交互点后撤半步面向 TP → 真实按住交互行完成撤离读条
 *  → 返回火烈鸟礁（motel）→ 再次进城校验身份清除为普通游客 → 状态回归。
 *
 * 产品口径（源码实读）：
 * - 红名身份：移动端长按 fire(mask 模式) → maskUp → 读条完成 setIdentity(criminal)（player.ts）。
 * - 撤离点：core/data/cityMaps.ts MIAMI_EXITS（exit_west/exit_east）；drops.ts registerInteraction("exit")
 *   city 菜单 option id=use、hold=true；读条 EXIT_CONFIG.castSec=1.5。联机 city→tavern 由
 *   net/realmScene.ts:1406-1409 pageHop 自动切到火烈鸟礁（motel）。
 * - 撤离读条会被 NPC 受击打断：god 只锁血 1HP（combat.ts:532-535），interruptOnHit 仍走
 *   INTERRUPT.Damage；exit begin 无 kind → LAND_CHANNEL。前端 02-exit-menu 可见投降/威胁标。
 *   兜底：S3/S4 前 SPAWN_ENEMY clear + MIAMI_POPULATION bots=false，hold 未离城则清敌重试。
 * - 定位：/__qa/entities 实时列出 exit 交互物；/__qa/stand?id=<exitId> 给出 nearestPoint/stand/radius
 *   与 tpCheck。computeBackstepStand 以交互点后撤 HALF_STEP_BACK_M=0.5m（限制在实时半径内）生成
 *   TP 点；Admin teleport 只送 XYZ，落地后真实触控拖拽把镜头/身体面向交互面，再校验 hudMenu。
 * - 身份权威判据：QA /__qa/status player.identity（location.ts:4197 syncPlayer ch.faction=p.identity）。
 * - S1 若现场身份不是 civilian（上一轮红名残留），先 Admin IDENTITY civilian 再拍基线，再开阔点 TP。
 * - 收尾：finalize 清理顺序清理 hook → 移除 GM 武器（无）→ 恢复基线身份 → 治疗（无），并校验无残留。
 * - 断点续跑（仅 debug 包 + RN_ANDROID_DEBUG_RESUME=1）：S1..S6 经 runtime.runStep 记录状态/坐标/
 *   朝向/截图到 checkpoint；重跑时若设备仍在 Unity 同场景，确认位置或 TP 回保存坐标并恢复朝向角度，
 *   只执行未完成步骤（跳过步骤的门与证据来源写入 result.debugResume，不伪造通过）。
 * - 结果：result.json 含中文业务 frontendDisplay（由 assert.json 合同与 displayBuilder 派生），不伪造通过。
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {runOpenAreaTp} from '../flows/open-area-tp.mjs';
import {runResourceTp, selectResourceTargets} from '../flows/resource-tp.mjs';
import {
  evaluateIdentity, evaluateHudIdentity, evaluateMaskUpActive, isActionIdle, findControl,
} from '../flows/hud-semantics.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-018.assert.json'), 'utf8'));
const CASE_ID = 'RN-018';
const SHOTS = ['01-start.png', '02-exit-menu.png', '03-at-motel.png', '04-reentered-tourist.png'];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', criminal: 'verified', exitTp: 'verified', exitMenu: 'verified',
  evacuated: 'verified', motel: 'verified', reenter: 'verified', tourist: 'verified',
  restore: 'verified', screenshots: 'verified', cleanup: 'verified',
});
const SLEEP = ms => new Promise(resolve => setTimeout(resolve, ms));

function describeDisplay(result) {
  const g = result.gates || {};
  const bad = String(result.reason || '').slice(0, 100);
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status: ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed', message: `${fail}${bad ? `（${bad}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.onFoot === 'verified', '已直达迈阿密并归一为步行开阔点', '进城或步行开阔点前置未完成'),
    step(g.criminal === 'verified', '已通过真实戴面具读条成为红名劫匪', '红名劫匪前置未建立'),
    step(g.exitTp === 'verified' && g.exitMenu === 'verified', '已实时查询撤离区资源点、后撤半步面向 TP 并出现撤离菜单', '撤离区资源点/站位/菜单校验未通过'),
    step(g.evacuated === 'verified' && g.motel === 'verified', '按住交互完成撤离读条并返回火烈鸟礁', '撤离读条或到达火烈鸟礁未通过'),
    step(g.reenter === 'verified' && g.tourist === 'verified', '再次进城身份已清除为普通游客', '再次进城或身份恢复校验未通过'),
    step(g.restore === 'verified', '收尾状态已回归基线且无 GM 生成残留', '收尾状态回归未通过'),
  ];
}
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

test('RN-018 红名活着离城后身份恢复：撤离回火烈鸟礁并再次进城为普通游客', async ({}, info) => {
  test.setTimeout(720_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '红名活着离城后身份恢复', module: '04 主城进入与身份切换',
    scope: 'city-redname-evacuate-identity-restore',
    info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'criminal'], ['A2', 'exitTp'], ['A3', 'evacuated'], ['A4', 'tourist'], ['A5', 'restore']],
    shotNames: SHOTS, displayBuilder,
  });
  const result = runtime.result;
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    // S1：进城归一为步行开阔点（普通游客基线）。
    // 上一轮失败可能把角色留在 criminal；基线若按现场快照会把游客合同写成劫匪。
    // GM IDENTITY→civilian 是构造 S1 前置（AGENTS.md），不是放宽戴面具断言。
    await runtime.runStep('S1', 'city-entry', async () => {
      const statusNow = await runtime.readStatus();
      const liveIdentity = statusNow?.player?.identity ?? null;
      if (liveIdentity !== 'civilian') {
        const ack = await runtime.setIdentity('civilian');
        const waited = await runtime.waitIdentity('civilian');
        result.identityNormalize = {from: liveIdentity, ack: {ok: ack?.ok === true, reason: ack?.reason ?? null},
          waited: waited.ok === true};
        if (!waited.ok) throw new Error('data-precondition: civilian-baseline-unverified');
        const pending = await runtime.waitEconomyUnlocked({why: 'after-civilian-identity'});
        if (!pending.ok) throw new Error(`data-precondition: economy-action-locked:${pending.reason}`);
      }
      await runtime.setIdentityBaseline();
      const hint = await runtime.dismissHintCards();
      result.hint = hint;
      const runCivilianOpenArea = () => runOpenAreaTp({
        readStatus: () => runtime.readStatus(),
        readEntities: () => runtime.readEntities(),
        teleport: point => runtime.teleport(point),
        readUi: () => runtime.readUi(),
        readDom: () => runtime.readSceneDom(),
        requireHud: dom => {
          const verdict = evaluateHudIdentity(dom, 'civilian');
          return {ok: verdict.ok, reason: verdict.reasons?.[0] ?? null};
        },
        expectedScene: 'roam', onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
      });
      let onFoot = await runCivilianOpenArea();
      // 全部候选仍被 Admin TP 拒绝时换席一次（PC reenterSceneForClaim），不循环。
      // 单点 20011 不是经济锁：open-area-tp 会换近环重试，见 tools.ts:926 + admin.go:606-615。
      if (!onFoot.ok && /open-area-tp-rejected/.test(onFoot.reason ?? '')) {
        const renewed = await runtime.renewCitySession({why: 's1-tp-all-candidates-rejected'});
        result.citySessionRenewS1 = {ok: renewed.ok === true, reason: renewed.reason ?? null, epoch: renewed.epoch ?? null};
        if (!renewed.ok) throw new Error(`data-precondition: city-session-renew-${renewed.reason ?? 'unverified'}`);
        onFoot = await runCivilianOpenArea();
      }
      result.onFoot = {ok: onFoot.ok, status: onFoot.status, reason: onFoot.reason ?? null,
        candidate: onFoot.candidate ?? null, evidence: onFoot.evidence ?? null};
      if (!onFoot.ok) throw new Error(`${onFoot.status}: ${onFoot.reason}`);
      const status0 = await runtime.readStatus();
      const identity0 = evaluateIdentity(status0, 'civilian', {sceneId: 'roam'});
      if (!identity0.ok) throw new Error(identity0.status === 'oracle-invalid'
        ? `oracle-invalid: ${identity0.reasons[0]}` : 'biz-fail: initial-identity-not-civilian');
      runtime.setGate('onFoot', 'verified');
      runtime.setStep('S1', {id: 'S1', name: 'city-entry', status: 'executed', onFoot: onFoot.candidate ?? null});
      return {onFoot: onFoot.candidate ?? null, identity: identity0.identity};
    });

    // S2：真实长按戴面具 → 读条 → 身份 criminal。
    await runtime.runStep('S2', 'redname-setup', async () => {
      const domBefore = await runtime.readSceneDom();
      const fireControl = findControl(domBefore, 'fire');
      if (!fireControl) throw new Error('oracle-invalid: fire-control-unexposed');
      if (fireControl.mode !== 'mask') throw new Error('data-precondition: mask-button-mode-unavailable');
      await runtime.holdControl('fire', 650);
      const upWait = await runtime.waitFor(async () => {
        const ui = await runtime.readUi();
        const verdict = evaluateMaskUpActive(ui);
        return {ok: verdict.ok, verdict};
      }, {timeoutMs: 3000, pollMs: 120, label: 'maskup-start'});
      if (!upWait.ok) throw new Error('data-precondition: maskup-not-started');
      let statusCrim = null, uiCrim = null;
      const deadline = Date.now() + 9000;
      do {
        try { uiCrim = await runtime.readUi(); } catch { uiCrim = null; }
        try { statusCrim = await runtime.readStatus(); } catch { statusCrim = null; }
        if (isActionIdle(uiCrim) === true && statusCrim?.player?.identity === 'criminal') break;
        await SLEEP(160);
      } while (Date.now() < deadline);
      const identityCrim = evaluateIdentity(statusCrim, 'criminal', {sceneId: 'roam'});
      if (!identityCrim.ok) throw new Error('data-precondition: criminal-setup-unverified');
      const domCrim = await runtime.readSceneDom();
      result.criminalSetup = {identity: identityCrim, actionIdle: isActionIdle(uiCrim) === true,
        toasts: domCrim.toasts ?? []};
      runtime.setGate('criminal', 'verified');
      runtime.setStep('S2', {id: 'S2', name: 'redname-setup', status: 'executed', identity: identityCrim.identity});
      await runtime.takeScreenshot('01-start.png', 'S2:redname-in-city', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {identity: identityCrim.identity, fireModeBefore: fireControl.mode};
    });

    // S3：清附近敌对 bot → 实时查询撤离区资源点（exit_west 优先 / exit_east）
    // → 用 live nearestPoint 后撤半步 TP（远距 navFallback/上一轮 XYZ 不当站位）
    // → 落地后再查 /__qa/stand，按 live nearestPoint 重新正对 → 撤离菜单。
    const exitStep = await runtime.runStep('S3', 'exit-resource-tp', async () => {
      result.combatQuietS3 = await runtime.quietCityCombatants({why: 'before-exit-tp'});
      const entities = await runtime.readEntities('?includeInteractables=true&includeContainers=true&limit=32&kind=exit');
      if (entities.ok !== true) throw new Error('oracle-invalid: qa-entities-unexposed');
      let exits = selectResourceTargets(entities, {kinds: ['exit'], ids: ['exit_west', 'exit_east']});
      if (!exits.length) exits = selectResourceTargets(entities, {kinds: ['exit']});
      const order = new Map([['exit_west', 0], ['exit_east', 1]]);
      exits.sort((a, b) => (order.get(a.id) ?? 9) - (order.get(b.id) ?? 9) || (a.dist2d ?? 9999) - (b.dist2d ?? 9999));
      result.exitCandidates = exits.map(e => ({id: e.id, kind: e.kind, x: e.x, z: e.z, radius: e.radius, dist2d: e.dist2d, canInteractNow: e.canInteractNow}));
      if (!exits.length) throw new Error('data-precondition: city-exit-resource-unavailable');
      const exitAttempts = [];
      let exitAccepted = null;
      for (const exit of exits.slice(0, 4)) {
        const tp = await runResourceTp({
          targetId: exit.id,
          readStatus: () => runtime.readStatus(),
          readStand: id => runtime.readStand(id),
          teleport: point => runtime.teleport(point),
          alignFacing: args => runtime.alignFacing(args),
          readUi: () => runtime.readUi(),
          expectedScene: 'roam', onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
        });
        if (!tp.ok) {
          exitAttempts.push({id: exit.id, ok: false, status: tp.status, reason: tp.reason,
            plan: tp.plan ?? null, landing: tp.landing?.evidence ?? null,
            face: tp.face ? {ok: tp.face.ok === true, status: tp.face.status ?? null, reason: tp.face.reason ?? null} : null});
          continue;
        }
        const ui = await runtime.readUi();
        const menu = ui?.hudMenu ?? null;
        const option = (menu?.options ?? []).find(o => o.id === 'use' && !o.blocked && o.missingTool !== true && o.hold === true)
          ?? (menu?.options ?? []).find(o => !o.blocked && o.missingTool !== true && o.hold === true);
        const record = {id: exit.id, ok: Boolean(menu && menu.id === `inter:${exit.id}` && option),
          menuId: menu?.id ?? null, option: option ? {id: option.id, hold: option.hold === true, seconds: option.seconds ?? null} : null,
          options: (menu?.options ?? []).map(o => ({id: o.id, hold: o.hold === true, blocked: o.blocked ?? null})),
          plan: tp.plan, landing: tp.landing?.evidence ?? null, face: tp.face?.evidence?.final ?? null};
        exitAttempts.push(record);
        if (record.ok) { exitAccepted = {exit, tp, ui, menu, option}; break; }
      }
      result.exit = {attempts: exitAttempts, accepted: exitAccepted ? exitAttempts.find(a => a.ok) : null};
      if (!exitAccepted) throw new Error('data-precondition: exit-tp-or-menu-unverified');
      runtime.setGate('exitTp', 'verified');
      runtime.setGate('exitMenu', 'verified');
      runtime.setStep('S3', {id: 'S3', name: 'exit-resource-tp', status: 'executed',
        exitId: exitAccepted.exit.id, optionId: exitAccepted.option.id, plan: exitAccepted.tp.plan});
      await runtime.takeScreenshot('02-exit-menu.png', 'S3:exit-menu-verified', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      await runtime.persist();
      return {exitId: exitAccepted.exit.id, optionId: exitAccepted.option.id, menuId: exitAccepted.menu.id};
    });

    // S4：真实按住撤离行完成读条（castSec 1.5s）→ 场景切到 motel（火烈鸟礁）。
    // 到达门必须等 loadingHidden 稳态（PC waitSceneReady），截图不得落在 Warming Motel shaders。
    // 受击打断时 quietCityCombatants + 有界重试，不放宽「必须离城」口径。
    await runtime.runStep('S4', 'evacuate-to-motel', async () => {
      result.combatQuietS4 = await runtime.quietCityCombatants({why: 'before-exit-hold'});
      const holdRes = await runtime.holdCityExitUntilDeparted({
        optionId: exitStep.optionId, menuId: exitStep.menuId, durationMs: 3000, maxAttempts: 3,
      });
      result.exitHold = {optionId: exitStep.optionId, departed: holdRes.departed === true,
        attempts: holdRes.attempts ?? [], ok: holdRes.ok === true, reason: holdRes.reason ?? null};
      await runtime.resetTouch();
      await runtime.resetSceneDom();
      const arrival = await runtime.waitEvacuationArrival({timeoutMs: 120_000});
      result.arrival = arrival.ok ? {
        ok: true, mode: arrival.mode, attempts: arrival.attempts,
        locId: arrival.status?.scene?.locId ?? null, realmScene: arrival.status?.connection?.realmScene ?? null,
        identity: arrival.status?.player?.identity ?? null,
        alive: arrival.status?.player?.alive === true, inVehicle: arrival.status?.player?.inVehicle === true,
        motelEntry: arrival.entry ? {ok: arrival.entry.ok === true, stage: arrival.entry.stage ?? null,
          route: arrival.entry.evidence?.route ?? null} : null,
      } : {ok: false, mode: arrival.mode, attempts: arrival.attempts, error: arrival.error ?? null,
        foreground: arrival.foreground ?? null, locId: arrival.status?.scene?.locId ?? null};
      if (!arrival.ok || arrival.status?.player?.alive !== true) {
        const why = arrival.error ? `:${String(arrival.error).slice(0, 80)}` : '';
        throw new Error(`data-precondition: evacuation-arrival-unverified${why}`);
      }
      runtime.setGate('evacuated', 'verified');
      runtime.setGate('motel', 'verified');
      runtime.setStep('S4', {id: 'S4', name: 'evacuate-to-motel', status: 'executed',
        locId: result.arrival.locId, realmScene: result.arrival.realmScene,
        identityAtMotel: result.arrival.identity, holdMs: 3000});
      await runtime.takeScreenshot('03-at-motel.png', 'S4:arrived-motel', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      await runtime.persist();
      return {locId: result.arrival.locId, realmScene: result.arrival.realmScene, identity: result.arrival.identity ?? null};
    });

    // S5：再次直达迈阿密 → 校验身份已清除为普通游客（QA 接口 + HUD 语义）。
    await runtime.runStep('S5', 'city-reentry', async () => {
      const arrival = await runtime.travelMotelToCity({stepId: 'S5', stepName: 'city-reentry'});
      const statusReentry = await runtime.readStatus();
      const identityReentry = evaluateIdentity(statusReentry, runtime.baseline.identity, {sceneId: 'roam'});
      if (!identityReentry.ok) throw new Error(identityReentry.status === 'oracle-invalid'
        ? `oracle-invalid: reentry-${identityReentry.reasons[0]}`
        : `biz-fail: reentry-identity-${identityReentry.identity ?? 'unknown'}`);
      const hint2 = await runtime.dismissHintCards();
      const onFoot2 = await runOpenAreaTp({
        readStatus: () => runtime.readStatus(),
        readEntities: () => runtime.readEntities(),
        teleport: point => runtime.teleport(point),
        readUi: () => runtime.readUi(),
        readDom: () => runtime.readSceneDom(),
        requireHud: dom => {
          const verdict = evaluateHudIdentity(dom, 'civilian');
          return {ok: verdict.ok, reason: verdict.reasons?.[0] ?? null};
        },
        expectedScene: 'roam', onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
      });
      if (!onFoot2.ok) throw new Error(`${onFoot2.status}: reentry-onfoot-${onFoot2.reason}`);
      const statusFinal = await runtime.readStatus();
      const identityFinal = evaluateIdentity(statusFinal, runtime.baseline.identity, {sceneId: 'roam'});
      const domFinal = await runtime.readSceneDom();
      const hudFinal = evaluateHudIdentity(domFinal, runtime.baseline.identity);
      const finalOk = identityFinal.ok && hudFinal.ok;
      result.reentry = {...(result.reentry ?? {}), hint: hint2, onFoot: onFoot2.candidate ?? null,
        identity: identityFinal, hud: {signal: hudFinal.semantics?.signal ?? null,
          fireMode: hudFinal.semantics?.fireMode ?? null, weaponSlots: hudFinal.semantics?.weaponSlots ?? null},
        ok: finalOk};
      if (!finalOk) throw new Error(identityFinal.ok ? `biz-fail: reentry-hud-${hudFinal.reasons?.[0] ?? 'unverified'}` : `biz-fail: reentry-identity-${identityFinal.identity ?? 'unknown'}`);
      runtime.setGate('reenter', 'verified');
      runtime.setGate('tourist', 'verified');
      runtime.setStep('S5', {id: 'S5', name: 'city-reentry', status: 'executed',
        identity: identityFinal.identity, locId: statusFinal.scene?.locId ?? null,
        hudSignal: hudFinal.semantics?.signal ?? null});
      await runtime.takeScreenshot('04-reentered-tourist.png', 'S5:reentered-tourist', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {identity: identityFinal.identity, locId: statusFinal.scene?.locId ?? null,
        hudSignal: hudFinal.semantics?.signal ?? null};
    });

    // S6：收尾状态回归校验（无 GM 生成物品；身份/HP 与基线一致）。
    await runtime.runStep('S6', 'state-restore', async () => {
      const weaponsCleanup = await runtime.cleanupGmWeapons();
      const healRestore = await runtime.ensureHealRestored();
      const identityRestore = await runtime.restoreIdentityBaseline();
      const statusRestored = await runtime.readStatus();
      const identityRestored = evaluateIdentity(statusRestored, runtime.baseline.identity, {sceneId: 'roam'});
      const restoreOk = weaponsCleanup.every(item => item.removedVerified === true)
        && (healRestore.skipped === true || healRestore.ok === true)
        && identityRestore.ok === true && identityRestored.ok;
      result.restore = {weapons: weaponsCleanup, heal: healRestore, identity: identityRestore,
        statusIdentity: statusRestored?.player?.identity ?? null, ok: restoreOk};
      if (!restoreOk) throw new Error('data-precondition: state-restore-unverified');
      runtime.setGate('restore', 'verified');
      runtime.setStep('S6', {id: 'S6', name: 'state-restore', status: 'executed',
        identity: identityRestored.identity, gmWeapons: weaponsCleanup.length, hpDirty: healRestore.skipped !== true});
      await runtime.persist();
      return {ok: true, identity: identityRestored.identity};
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    await runtime.finalize();
  }
});
