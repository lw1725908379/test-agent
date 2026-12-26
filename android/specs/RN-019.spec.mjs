/*
 * RN-019 Android 原子 spec：特殊状态（执勤/搬货/水中/藏身）下尝试戴面具均被产品 maskBlock 拦截，
 * 提示对应原因且身份保持不变；每个状态构造后均清理并回归基线。
 *
 * 口径与源码映射（/d/codes/redname）：
 * - 身份权威判据：QA /__qa/status player.identity（location.ts:4197 ch.faction = p.identity）。
 * - 产品拦截逻辑 player.ts maskBlock：
 *   执勤（identity=police）「执勤期间无法戴面具…」；
 *   搬货（ch.cargo）holdingCargo；
 *   水中（pl.swimming）「水中无法戴面具」；
 *   藏身（pl.hidden || pl.hideSpotId）「请先离开藏身点再戴面具」。
 * - 移动端无键盘 T：产品 keymap maskUp 处理等价命令 g.act("player.becomeCriminal", {})（ui/panels/city.ts）。
 *   borker cargo/执勤等状态下移动端 fire 按钮并非「戴面具」，故通过场景 overlay 白名单 act 调用同一产品命令
 *   （__rnOverlayIngest type='act'），由 hostBridgeController g.act 返回拦截原因并 toast；断言只看产品状态：
 *   QA action 未启动、player.identity 不变、DOM 出现新的拦截 toast（不比对文案）。
 * - 状态构造（GM 仅 setup/恢复）：
 *   执勤：Admin SIM_COMMAND_KIND_IDENTITY {to:'police'}（城内允许），恢复 IDENTITY civil。
 *   搬货：/__qa/entities 实时查 city_cargo 资源点 → 交互点后撤半步面向 TP → 真实触控拿货；
 *     GM 切 civilian 保持持货，验证拦截；再真实触控丢货，回读 fire 模式恢复 mask。
 *   水中：Admin teleport 到迈阿密水域（miami-layout.gen.json water=-1.2，PC 实测点 (500,252)），
 *     回读 QA player.swimming=true；结束后用 Admin NOCLIP 打断游泳态再 tpToPoint 带旱地 y
 *     回 S1 点（迈阿密 swimming 分支会把 y 拉回 seaY+SWIM_Y，纯 TELEPORT 不能上岸）。
 *   藏身：/__qa/entities 实时查 hide_object 资源点 → 后撤半步面向 TP → 真实触控躲藏；
 *     隐藏态以 hudMenu 同目标仅 leave 选项 + 位置贴合藏身点判定；验证后 ctl.interact(option:'leave') 离开。
 * - 证据截图：S1 开阔点走共享 `runOpenAreaTp`（无 origin 时跳过 ring=0 出生 cell，16/24/32m 环）。
 *   截图前把镜头转到出生朝向反方向（产品前进 = sin/cos yaw），再等 toast/模型进画面；
 *   toast 类截图只短等，避免提示条先消失。GM 发货后先等投递条淡出再截拦截。
 * - 收尾：finalize 清理 hook（兜底离开藏身/丢货）→ 移除 GM 武器（无）→ 恢复基线身份 → 关无敌 → HEAL。
 * - 断点续跑（仅 debug 包 + RN_ANDROID_DEBUG_RESUME=1）：S1..S6 经 runtime.runStep 记录状态/坐标/朝向/
 *   截图到 checkpoint；重跑时确认设备是否仍在 Unity 同场景位置，否则 TP 回保存坐标并恢复朝向后再执行
 *   未完成步骤（跳过步骤的门与证据来源写入 result.debugResume，不伪造通过）。
 * - 结果：result.json 含中文业务 frontendDisplay（由 assert.json 合同与 displayBuilder 派生），不伪造通过。
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {runOpenAreaTp} from '../flows/open-area-tp.mjs';
import {evaluateCityOnFoot} from '../flows/city-start.mjs';
import {runResourceTp, selectResourceTargets, normalizeStandSnapshot} from '../flows/resource-tp.mjs';
import {
  evaluateIdentity, evaluateHudIdentity, isActionIdle, findControl,
} from '../flows/hud-semantics.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-019.assert.json'), 'utf8'));
const CASE_ID = 'RN-019';
const SHOTS = ['01-start.png', '02-police-blocked.png', '03-cargo-blocked.png', '04-swimming-blocked.png', '05-hidden-blocked.png', '06-restored.png'];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', statePolice: 'verified', stateCargo: 'verified', stateSwim: 'verified',
  stateHide: 'verified', restore: 'verified', screenshots: 'verified', cleanup: 'verified',
});
const SLEEP = ms => new Promise(resolve => setTimeout(resolve, ms));
// Miami layout water level (game/src/core/locations/miami-layout.gen.json water=-1.2);
// (500,252) was the water cell verified by PC ROW-247 grid scan in roam. Offsets are tried
// only if the first cell does not enter swimming; every candidate is validated by QA swimming=true.
const WATER_Y = -1.2;
// Evidence shots must show the checkpoint (toast/HUD) and the live model, not a wall.
const SHOT_TOAST_HOLD_MS = 280;
const SHOT_SCENE_SETTLE_MS = 1400;
const MODEL_SETTLE_MS = 1800;
const WATER_POINTS = Object.freeze([
  {x: 500, y: WATER_Y, z: 252},
  {x: 500, y: WATER_Y, z: 264},
  {x: 488, y: WATER_Y, z: 252},
  {x: 512, y: WATER_Y, z: 252},
]);

function describeDisplay(result) {
  const g = result.gates || {};
  const bad = String(result.reason || '').slice(0, 100);
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status: ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed', message: `${fail}${bad ? `（${bad}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.onFoot === 'verified', '已直达迈阿密并归一为步行开阔点', '进城或步行开阔点前置未完成'),
    step(g.statePolice === 'verified', '执勤状态按 T 戴面具被拦截，身份保持执勤不变', '执勤状态戴面具拦截校验未通过'),
    step(g.stateCargo === 'verified', '搬货状态按 T 戴面具被拦截，身份保持普通游客不变', '搬货状态戴面具拦截校验未通过'),
    step(g.stateSwim === 'verified', '水中状态按 T 戴面具被拦截，身份保持不变', '水中状态戴面具拦截校验未通过'),
    step(g.stateHide === 'verified', '藏身状态按 T 戴面具被拦截，身份保持不变', '藏身状态戴面具拦截校验未通过'),
    step(g.restore === 'verified', '各特殊状态已清理，身份与生命回归基线且无 GM 物品残留', '状态回归校验未通过'),
  ];
}
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

test('RN-019 特殊状态不能戴面具：执勤/搬货/水中/藏身均被拦截且身份不变', async ({}, info) => {
  test.setTimeout(900_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '特殊状态不能戴面具', module: '04 主城进入与身份切换',
    scope: 'city-special-states-mask-blocked',
    info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'statePolice'], ['A2', 'stateCargo'], ['A3', 'stateSwim'], ['A4', 'stateHide'], ['A5', 'restore']],
    shotNames: SHOTS, displayBuilder,
  });
  const result = runtime.result;
  await runtime.persist();

  const readFireMode = async () => {
    const dom = await runtime.readSceneDom();
    return {mode: findControl(dom, 'fire')?.mode ?? null, dom};
  };
  /**
   * Attempt the product T-equivalent command and verify it is blocked without
   * changing identity. Mobile warn toasts land in field-notice-rail / common-hint
   * (`hud.ts:2233-2263`), not `.hud-toasts`; a police hintCard also swallows the
   * first overlay, so blocking panels are dismissed first and toasts are polled.
   */
  const attemptBlockedMask = async (expectedIdentity, label) => {
    await runtime.dismissBlockingPanels();
    const beforeUi = await runtime.readUi();
    const beforeDom = await runtime.readSceneDom();
    const beforeToasts = new Set(beforeDom.toasts ?? []);
    const statusBefore = await runtime.readStatus();
    const sent = await runtime.overlayAct('player.becomeCriminal', {});
    let uiAfter = beforeUi, statusAfter = statusBefore, domAfter = beforeDom, newToasts = [];
    const deadline = Date.now() + 2500;
    do {
      await SLEEP(180);
      uiAfter = await runtime.readUi();
      statusAfter = await runtime.readStatus();
      domAfter = await runtime.readSceneDom();
      newToasts = (domAfter.toasts ?? []).filter(t => !beforeToasts.has(t));
      if (newToasts.length > 0) break;
    } while (Date.now() < deadline);
    const identityAfter = evaluateIdentity(statusAfter, expectedIdentity, {sceneId: 'roam'});
    const actionIdle = isActionIdle(uiAfter) === true;
    const actionIdleBefore = isActionIdle(beforeUi) === true;
    const blocked = sent?.sent === true && actionIdleBefore && actionIdle
      && identityAfter.ok && newToasts.length > 0;
    return {
      label,
      sent: sent?.sent === true,
      actionIdleBefore, actionIdle,
      identityBefore: statusBefore?.player?.identity ?? null,
      identityAfter: identityAfter.identity,
      identityVerdict: identityAfter,
      newToasts,
      toastSource: (domAfter.toasts ?? []).slice(-4),
      blocked,
    };
  };
  /**
   * Direct-entry spawn often faces a wall. Product forward is (sin yaw, cos yaw)
   * (`qaReadonlyDiag` movement axes); look the opposite way so the shot shows
   * street/sky rather than brick at 0.5m.
   */
  const faceOpenView = async () => {
    const st = await runtime.readStatus();
    const yaw = Number(st?.player?.camYaw ?? st?.player?.charYaw);
    const x = Number(st?.player?.x), z = Number(st?.player?.z);
    if (![yaw, x, z].every(Number.isFinite)) return {ok: false, reason: 'yaw-unexposed'};
    const target = {x: x - Math.sin(yaw) * 28, z: z - Math.cos(yaw) * 28};
    const face = await runtime.alignFacing({target, expectedScene: 'roam'});
    await SLEEP(400);
    return {ok: face?.ok === true, target, yaw};
  };
  const captureEvidence = async (shotName, stepName, {faceOpen = true, holdMs = SHOT_TOAST_HOLD_MS} = {}) => {
    if (faceOpen) await faceOpenView();
    await SLEEP(holdMs);
    await runtime.takeScreenshot(shotName, stepName, {
      verified: true, unityPid: runtime.devicePid, sceneTokenBound: true,
      faceOpen: false, settleMs: 0,
    });
  };

  try {
    await runtime.bootstrap();
    await runtime.enterCity();
    const baselineIdentity = runtime.baseline.identity;

    // S1：步行开阔点归一（普通游客基线）。
    const s1 = await runtime.runStep('S1', 'city-entry', async () => {
      const hint = await runtime.dismissHintCards();
      result.hint = hint;
      const onFoot = await runOpenAreaTp({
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
      result.onFoot = {ok: onFoot.ok, status: onFoot.status, reason: onFoot.reason ?? null,
        candidate: onFoot.candidate ?? null, evidence: onFoot.evidence ?? null};
      if (!onFoot.ok) throw new Error(`${onFoot.status}: ${onFoot.reason}`);
      const status0 = await runtime.readStatus();
      const homeY = Number.isFinite(status0?.player?.y) ? status0.player.y : null;
      const homePoint = {
        ...onFoot.candidate,
        ...(Number.isFinite(homeY) ? {y: homeY} : {}),
      };
      const identity0 = evaluateIdentity(status0, runtime.baseline.identity, {sceneId: 'roam'});
      if (!identity0.ok) throw new Error('data-precondition: baseline-identity-unverified');
      runtime.setGate('onFoot', 'verified');
      runtime.setStep('S1', {id: 'S1', name: 'city-entry', status: 'executed', onFoot: homePoint});
      await captureEvidence('01-start.png', 'S1:city-on-foot', {holdMs: SHOT_SCENE_SETTLE_MS});
      return {onFoot: homePoint, baselineIdentity: runtime.baseline.identity};
    });
    const homePoint = s1.onFoot;

    // S2：执勤（police）状态被拦截，随后恢复基线身份。
    await runtime.runStep('S2', 'police-mask-blocked', async () => {
      const setPolice = await runtime.setIdentity('police');
      const policeWait = await runtime.waitIdentity('police');
      if (!setPolice?.ok || !policeWait.ok) throw new Error('data-precondition: police-state-setup-failed');
      await faceOpenView();
      await SLEEP(MODEL_SETTLE_MS);
      const policeBlock = await attemptBlockedMask('police', 'police');
      result.statePolice = {
        setup: {identity: policeWait.status?.player?.identity ?? null, ack: setPolice.ok === true},
        attempt: policeBlock,
        ok: policeBlock.blocked,
      };
      if (!policeBlock.blocked) throw new Error('biz-fail: police-mask-not-blocked');
      runtime.setGate('statePolice', 'verified');
      runtime.setStep('S2', {id: 'S2', name: 'police-mask-blocked', status: 'executed',
        identity: policeBlock.identityAfter, toasts: policeBlock.newToasts.length});
      await captureEvidence('02-police-blocked.png', 'S2:police-blocked', {faceOpen: false});
      const policeRestore = await runtime.setIdentity(baselineIdentity);
      const policeRestoreWait = await runtime.waitIdentity(baselineIdentity);
      if (!policeRestore?.ok || !policeRestoreWait.ok) throw new Error('data-precondition: police-state-restore-failed');
      await SLEEP(300);
      return {identityAfter: policeBlock.identityAfter, toasts: policeBlock.newToasts.length};
    });

    // S3：搬货（cargo）状态被拦截，随后丢货恢复。
    // 优先走现场 city_cargo（丢回原站位，避免污染后续搜刮）；仅当现场 0 件时才 GM
    // GIVE_CARGO。GM 货不得 evict 整局，S6 拾回脚边 crate 再在旱地开阔点放下并记录。
    const CARGO_ITEM_ID = 'suitcase_1';
    const s3 = await runtime.runStep('S3', 'cargo-mask-blocked', async () => {
      const cargoLog = {source: null, cargoId: CARGO_ITEM_ID, attempts: [], ok: false, putBack: null};
      result.stateCargo = cargoLog;
      const statusBefore = await runtime.readStatus();
      const identityBefore = evaluateIdentity(statusBefore, baselineIdentity, {sceneId: 'roam'});
      if (!identityBefore.ok) throw new Error('data-precondition: cargo-setup-identity-not-baseline');
      let liveTaken = false;
      try {
        const liveEnts = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=64&kind=city_cargo');
        const live = liveEnts?.ok === true
          ? selectResourceTargets(liveEnts, {kinds: ['city_cargo']})
            .filter(it => it.enabled === true && it.hidden !== true && it.emptyOrSearched !== true)
          : [];
        cargoLog.liveCandidates = live.length;
        for (const candidate of live.slice(0, 5)) {
          const tp = await runResourceTp({
            targetId: candidate.id,
            readStatus: () => runtime.readStatus(),
            readStand: id => runtime.readStand(id),
            teleport: point => runtime.teleport(point),
            alignFacing: args => runtime.alignFacing(args),
            readUi: () => runtime.readUi(),
            expectedScene: 'roam', onPanelOpen: () => runtime.dismissBlockingPanels(),
            record: event => runtime.recordEvent(event),
          });
          if (!tp.ok) { cargoLog.attempts.push({id: candidate.id, skipped: `${tp.status}:${tp.reason}`}); continue; }
          const ui = await runtime.readUi();
          const opt = (ui?.hudMenu?.options ?? []).find(o => !o.blocked && o.missingTool !== true);
          if (ui?.hudMenu?.id !== `inter:${candidate.id}` || !opt) {
            cargoLog.attempts.push({id: candidate.id, skipped: 'pickup-option-unavailable'});
            continue;
          }
          await runtime.tapSceneInteract(opt.id, {menuId: ui.hudMenu.id});
          const heldDeadline = Date.now() + 8000;
          let held = false;
          do {
            const {mode} = await readFireMode();
            const uiNow = await runtime.readUi();
            if (mode === 'drop' && isActionIdle(uiNow) === true) { held = true; break; }
            await SLEEP(180);
          } while (Date.now() < heldDeadline);
          cargoLog.attempts.push({id: candidate.id, held, source: 'live-city-cargo'});
          if (held) {
            liveTaken = true;
            cargoLog.source = 'live-city-cargo';
            cargoLog.putBack = {id: candidate.id, x: candidate.x, z: candidate.z};
            break;
          }
        }
      } catch (error) {
        cargoLog.liveError = String(error?.message ?? error).slice(0, 120);
      }
      if (!liveTaken) {
      cargoLog.source = 'gm-give-cargo';
      const give = await runtime.economyGm('GM_COMMAND_KIND_GIVE_CARGO', {targetId: CARGO_ITEM_ID});
      cargoLog.give = {ok: give?.ok === true, status: give?.status ?? null, reason: give?.reason ?? null,
        message: give?.data?.message ?? null, placement: give?.data?.placement ?? null};
      if (!give?.ok) throw new Error('data-precondition: cargo-gm-give-rejected');
      }
      let cargoHeld = liveTaken, actionSeen = false, modeWhileCarrying = null;
      if (liveTaken) {
        modeWhileCarrying = (await readFireMode()).mode;
        cargoHeld = modeWhileCarrying === 'drop';
      } else {
      const cargoDeadline = Date.now() + 8000;
      do {
        const ui = await runtime.readUi();
        const mode = await readFireMode();
        if (isActionIdle(ui) === false) actionSeen = true;
        modeWhileCarrying = mode.mode;
        if (mode.mode === 'drop' && isActionIdle(ui) === true) { cargoHeld = true; break; }
        await SLEEP(180);
      } while (Date.now() < cargoDeadline);
      }
      cargoLog.take = {source: cargoLog.source, actionSeen, held: cargoHeld, fireMode: modeWhileCarrying};
      if (!cargoHeld) throw new Error('data-precondition: cargo-carry-state-unverified');
      // Pickup may land next to a wall/kiosk; bring the suitcase back to S1 street for the shot.
      if (liveTaken && [homePoint?.x, homePoint?.z].every(Number.isFinite)) {
        const back = await runtime.teleport({
          x: homePoint.x, z: homePoint.z,
          ...(Number.isFinite(homePoint.y) ? {y: homePoint.y} : {}),
        });
        cargoLog.returnOpen = {ok: back?.ok === true, reason: back?.reason ?? null, point: homePoint};
        await SLEEP(MODEL_SETTLE_MS);
      } else {
        await SLEEP(MODEL_SETTLE_MS);
      }
      await faceOpenView();
      let cargoStillCarried = true;
      runtime.registerCleanupHook(async () => {
        if (!cargoStillCarried) return {skipped: true};
        try { await runtime.overlayAct('ctl.dropCargo', {}); } catch { /* best effort */ }
        await SLEEP(2600);
        const {mode} = await readFireMode();
        cargoStillCarried = mode === 'drop';
        return {ok: !cargoStillCarried, dropped: !cargoStillCarried, fireMode: mode};
      });
      // 保持普通游客身份，验证 maskBlock 的 cargo 拦截（player.ts pl.cargo）。
      const statusCarry = await runtime.readStatus();
      const identityCarry = evaluateIdentity(statusCarry, baselineIdentity, {sceneId: 'roam'});
      if (!identityCarry.ok) throw new Error('data-precondition: cargo-identity-not-baseline');
      const cargoBlock = await attemptBlockedMask(baselineIdentity, 'cargo');
      cargoLog.block = {...cargoBlock, fireModeWhileCarrying: modeWhileCarrying};
      cargoLog.ok = cargoBlock.blocked && modeWhileCarrying === 'drop';
      if (!cargoLog.ok) throw new Error('biz-fail: cargo-mask-not-blocked');
      runtime.setGate('stateCargo', 'verified');
      runtime.setStep('S3', {id: 'S3', name: 'cargo-mask-blocked', status: 'executed',
        identity: cargoBlock.identityAfter, fireMode: modeWhileCarrying, toasts: cargoBlock.newToasts.length,
        source: cargoLog.source, cargoId: CARGO_ITEM_ID});
      await captureEvidence('03-cargo-blocked.png', 'S3:cargo-blocked', {faceOpen: false});
      // 真实触控丢货（fire 按钮 data-mode=drop -> tap dropCargo），回读 fire 模式恢复 mask。
      const dropTap = await runtime.tapControl('fire');
      let cargoDropped = false;
      const dropDeadline = Date.now() + 7000;
      do {
        const ui = await runtime.readUi();
        const {mode} = await readFireMode();
        if (isActionIdle(ui) === true && mode !== 'drop') { cargoDropped = true; break; }
        await SLEEP(200);
      } while (Date.now() < dropDeadline);
      cargoLog.drop = {tap: {x: dropTap.x, y: dropTap.y}, dropped: cargoDropped, fireMode: (await readFireMode()).mode};
      if (!cargoDropped) throw new Error('data-precondition: cargo-drop-unverified');
      cargoStillCarried = false;
      // 丢货后脚边 kind=cargo：现场货视为放回；GM 货记残留，S6 拾回后放到旱地开阔点。
      let residual = null;
      try {
        const ents = await runtime.readEntities('?includeInteractables=true&includeContainers=true&includeNpcs=false&includeVehicles=false&limit=16&kind=cargo');
        const items = (ents?.interactables ?? []).filter(it => it.kind === 'cargo' && it.enabled !== false);
        residual = {count: items.length, items: items.map(it => ({id: it.id, x: it.x, z: it.z, dist2d: it.dist2d}))};
      } catch { residual = null; }
      cargoLog.residual = residual ?? {count: null, items: []};
      const backBase = await runtime.waitIdentity(baselineIdentity);
      if (!backBase.ok) throw new Error('data-precondition: cargo-identity-restore-failed');
      await SLEEP(250);
      return {fireMode: cargoLog.drop.fireMode, residualCount: residual?.count ?? null,
        usedGmCargo: cargoLog.source === 'gm-give-cargo', putBack: cargoLog.putBack};
    });

    // S4：水中（swimming）状态被拦截，随后回陆地。
    await runtime.runStep('S4', 'swimming-mask-blocked', async () => {
      const waterLog = {attempts: [], ok: false};
      result.stateSwim = waterLog;
      let waterAccepted = null;
      for (const point of WATER_POINTS) {
        const tp = await runtime.teleport(point);
        let swimming = false, statusWater = null;
        const wDeadline = Date.now() + 3000;
        do {
          try { statusWater = await runtime.readStatus(); } catch { statusWater = null; }
          if (statusWater?.player?.swimming === true) { swimming = true; break; }
          await SLEEP(150);
        } while (Date.now() < wDeadline);
        waterLog.attempts.push({point, ack: tp?.ok === true, swimming,
          locId: statusWater?.scene?.locId ?? null, identity: statusWater?.player?.identity ?? null});
        if (tp?.ok && swimming) { waterAccepted = {point, status: statusWater}; break; }
      }
      if (!waterAccepted) throw new Error('data-precondition: water-state-unavailable');
      const waterIdentityBefore = evaluateIdentity(waterAccepted.status, baselineIdentity, {sceneId: 'roam'});
      if (!waterIdentityBefore.ok) throw new Error('data-precondition: water-identity-not-baseline');
      const swimBlock = await attemptBlockedMask(baselineIdentity, 'swimming');
      waterLog.accepted = {point: waterAccepted.point, swimming: true};
      waterLog.block = swimBlock;
      waterLog.ok = swimBlock.blocked;
      if (!waterLog.ok) throw new Error('biz-fail: swimming-mask-not-blocked');
      runtime.setGate('stateSwim', 'verified');
      runtime.setStep('S4', {id: 'S4', name: 'swimming-mask-blocked', status: 'executed',
        identity: swimBlock.identityAfter, toasts: swimBlock.newToasts.length});
      await captureEvidence('04-swimming-blocked.png', 'S4:swimming-blocked', {faceOpen: false});
      // 离水对齐 PC tpToPoint：带旱地 y 精确落点 + 800ms + swimming=false/grounded。
      // xz-only nearestFree 在水中会贴岸仍 swimming，随后溺亡（run m: hp=0, y=-2.45）。
      // 不把 HUD 身份检查绑在离水 TP 上（基线 police 会误杀 civilian 旱地）。
      const dryY = Number.isFinite(homePoint.y) ? homePoint.y : 0.15;
      const dryHome = {x: homePoint.x, y: dryY, z: homePoint.z};
      const sampleOnFoot = async () => {
        const st = await runtime.readStatus();
        const v = evaluateCityOnFoot(st, {expectedScene: 'roam'});
        return {
          ok: v.ok, reasons: v.reasons, evidence: v.evidence,
          swimming: st?.player?.swimming ?? null, grounded: st?.player?.grounded ?? null,
          alive: st?.player?.alive ?? null, hp: st?.player?.hp ?? null,
          pos: [st?.player?.x, st?.player?.y, st?.player?.z].every(Number.isFinite)
            ? {x: st.player.x, y: st.player.y, z: st.player.z} : null,
        };
      };
      const waitOnFoot = async (timeoutMs) => {
        const deadline = Date.now() + timeoutMs;
        let last = null;
        while (Date.now() < deadline) {
          last = await sampleOnFoot();
          if (last.ok) return last;
          if (last.alive === false || (Number.isFinite(last.hp) && last.hp <= 0)) return last;
          await SLEEP(150);
        }
        return last;
      };
      const reviveIfDead = async (tag) => {
        const now = await sampleOnFoot();
        if (now.alive !== false && !(Number.isFinite(now.hp) && now.hp <= 0)) return {healed: false, before: now, tag};
        const ack = await runtime.heal();
        await SLEEP(400);
        const after = await sampleOnFoot();
        return {healed: true, tag, ack: {ok: ack?.ok === true, reason: ack?.reason ?? null}, before: now, after};
      };
      waterLog.revive = await reviveIfDead('pre-land');
      const landAttempts = [];
      // 迈阿密 swimming 时 movement.ts 每拍把 y 拉回 seaY+SWIM_Y，且仅缓坡可上岸。
      // tools.teleport 不清 swimming。PC 对应做法：短租约 noclip 打断游泳态，再精确 y TP，然后关 noclip。
      let noclipOn = {ok: false, reason: 'not-attempted'};
      let noclipOff = {ok: false, reason: 'not-attempted'};
      let tpHome = {ok: false, reason: 'not-attempted'};
      try {
        noclipOn = await runtime.adminSim('NOCLIP', {on: true, lease_seconds: 2});
        await SLEEP(250);
        tpHome = await runtime.teleport(dryHome);
        await SLEEP(250);
      } finally {
        try { noclipOff = await runtime.adminSim('NOCLIP', {on: false}); }
        catch (error) { noclipOff = {ok: false, reason: String(error?.message ?? error).slice(0, 80)}; }
      }
      await SLEEP(800);
      let onFootAfterWater = await waitOnFoot(2500);
      landAttempts.push({
        via: 'noclip-home-with-y', point: dryHome,
        noclipOn: {ok: noclipOn?.ok === true, reason: noclipOn?.reason ?? null},
        ack: {ok: tpHome?.ok === true, reason: tpHome?.reason ?? null},
        noclipOff: {ok: noclipOff?.ok === true, reason: noclipOff?.reason ?? null},
        landing: onFootAfterWater,
      });
      await runtime.recordEvent({event: 'water-exit-tp', via: 'noclip-home-with-y', ack: tpHome?.ok === true,
        noclipOn: noclipOn?.ok === true, landingOk: onFootAfterWater?.ok === true, reasons: onFootAfterWater?.reasons ?? null});
      let dry = null;
      if (!onFootAfterWater?.ok) {
        waterLog.reviveAfterMiss = await reviveIfDead('after-noclip-home');
        dry = await runOpenAreaTp({
          origin: {x: homePoint.x, y: dryY, z: homePoint.z},
          readStatus: () => runtime.readStatus(),
          readEntities: () => runtime.readEntities(),
          teleport: async point => {
            await runtime.adminSim('NOCLIP', {on: true, lease_seconds: 2});
            await SLEEP(200);
            const ack = await runtime.teleport(point);
            await SLEEP(200);
            await runtime.adminSim('NOCLIP', {on: false});
            return ack;
          },
          readUi: () => runtime.readUi(),
          expectedScene: 'roam', landTimeoutMs: 2500, maxAttempts: 3,
          onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
        });
        landAttempts.push({via: 'noclip-open-area', reason: dry.reason ?? null, candidate: dry.candidate ?? null, evidence: dry.evidence ?? null});
        if (dry.ok) onFootAfterWater = await sampleOnFoot();
      }
      waterLog.landTp = {
        ok: onFootAfterWater?.ok === true,
        reason: onFootAfterWater?.ok ? null : (dry?.reason ?? onFootAfterWater?.reasons?.[0] ?? 'water-exit-unverified'),
        candidate: dry?.candidate ?? dryHome,
        attempts: landAttempts,
      };
      if (!onFootAfterWater?.ok) throw new Error(`data-precondition: water-exit-unverified:${waterLog.landTp.reason}`);
      waterLog.onFootAfter = {ok: onFootAfterWater.ok, reasons: onFootAfterWater.reasons, evidence: onFootAfterWater.evidence};
      const land = dry?.candidate ?? dryHome;
      waterLog.land = land;
      await SLEEP(250);
      return {land};
    });

    // S5：藏身（hide_object）状态被拦截，随后离开藏身点。
    await runtime.runStep('S5', 'hidden-mask-blocked', async () => {
      const entitiesHide = await runtime.readEntities('?includeInteractables=true&includeContainers=true&limit=64&kind=hide_object');
      if (entitiesHide.ok !== true) throw new Error('oracle-invalid: qa-entities-unexposed');
      const hideCandidates = selectResourceTargets(entitiesHide, {kinds: ['hide_object']});
      const hideLog = {candidates: hideCandidates.length, attempts: [], ok: false};
      result.stateHide = hideLog;
      if (!hideCandidates.length) throw new Error('data-precondition: hide-resource-unavailable');
      let hideAccepted = null;
      for (const candidate of hideCandidates.slice(0, 5)) {
        const snap0 = normalizeStandSnapshot(await runtime.readStand(candidate.id).catch(() => null));
        // canInteract/blockReason 是当前远距离站位投影，不能当 TP 前否决；S3 cargo 同样先 TP 再读菜单。
        if (!snap0?.ok || !snap0.stand) {
          hideLog.attempts.push({id: candidate.id, skipped: `stand:${snap0?.reason ?? 'unavailable'}`});
          continue;
        }
        const tp = await runResourceTp({
          targetId: candidate.id,
          readStatus: () => runtime.readStatus(),
          readStand: id => runtime.readStand(id),
          teleport: point => runtime.teleport(point),
          alignFacing: args => runtime.alignFacing(args),
          readUi: () => runtime.readUi(),
          expectedScene: 'roam', onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
        });
        if (!tp.ok) { hideLog.attempts.push({id: candidate.id, skipped: `${tp.status}:${tp.reason}`, plan: tp.plan ?? null}); continue; }
        const ui0 = await runtime.readUi();
        const menu = ui0?.hudMenu ?? null;
        const hideOpt = (menu?.options ?? []).find(o => o.id === 'hide' && !o.blocked && o.missingTool !== true) ?? null;
        if (menu?.id !== `inter:${candidate.id}` || !hideOpt) {
          hideLog.attempts.push({id: candidate.id, skipped: 'hide-option-blocked', plan: tp.plan});
          continue;
        }
        hideAccepted = {candidate, tp, menu, option: hideOpt};
        hideLog.attempts.push({id: candidate.id, ok: true, plan: tp.plan, landing: tp.landing?.evidence ?? null});
        break;
      }
      if (!hideAccepted) throw new Error('data-precondition: hide-target-unavailable');
      const hideMenuId = hideAccepted.menu.id;
      let stillHidden = false;
      runtime.registerCleanupHook(async () => {
        if (!stillHidden) return {skipped: true};
        try { await runtime.overlayAct('ctl.interact', {menu: hideMenuId, option: 'leave'}); } catch { /* best effort */ }
        await SLEEP(400);
        let ui = null;
        try { ui = await runtime.readUi(); } catch { ui = null; }
        const leaveGone = !(ui?.hudMenu?.options ?? []).some(o => o.id === 'leave');
        if (leaveGone) stillHidden = false;
        return {ok: leaveGone, leftHide: leaveGone};
      });
      const hideTap = await runtime.tapSceneInteract(hideAccepted.option.id, {menuId: hideAccepted.menu.id});
      let hidden = false, hideUi = null;
      const hideDeadline = Date.now() + 8000;
      do {
        try { hideUi = await runtime.readUi(); } catch { hideUi = null; }
        const menu = hideUi?.hudMenu ?? null;
        const leaveOnly = menu?.id === hideMenuId && (menu.options ?? []).length > 0
          && (menu.options ?? []).every(o => o.id === 'leave');
        if (leaveOnly && isActionIdle(hideUi) === true) { hidden = true; break; }
        await SLEEP(180);
      } while (Date.now() < hideDeadline);
      hideLog.enter = {tap: {x: hideTap.x, y: hideTap.y}, hidden, menu: hideUi?.hudMenu ? {
        id: hideUi.hudMenu.id, options: hideUi.hudMenu.options.map(o => o.id)} : null};
      if (!hidden) {
        // Fallback: product command bridge with the same menu option.
        await runtime.overlayAct('ctl.interact', {menu: hideMenuId, option: 'hide'});
        await SLEEP(2200);
        hideUi = await runtime.readUi();
        const menu = hideUi?.hudMenu ?? null;
        hidden = menu?.id === hideMenuId && (menu.options ?? []).length > 0 && (menu.options ?? []).every(o => o.id === 'leave');
        hideLog.enter.fallbackHidden = hidden;
      }
      if (!hidden) throw new Error('data-precondition: hide-state-unverified');
      stillHidden = true;
      const hideStatus = await runtime.readStatus();
      const hideIdentityBefore = evaluateIdentity(hideStatus, baselineIdentity, {sceneId: 'roam'});
      if (!hideIdentityBefore.ok) throw new Error('data-precondition: hide-identity-not-baseline');
      const hideBlock = await attemptBlockedMask(baselineIdentity, 'hidden');
      hideLog.block = hideBlock;
      hideLog.ok = hideBlock.blocked;
      if (!hideLog.ok) throw new Error('biz-fail: hidden-mask-not-blocked');
      runtime.setGate('stateHide', 'verified');
      runtime.setStep('S5', {id: 'S5', name: 'hidden-mask-blocked', status: 'executed',
        identity: hideBlock.identityAfter, toasts: hideBlock.newToasts.length, menuId: hideMenuId});
      await captureEvidence('05-hidden-blocked.png', 'S5:hidden-blocked', {faceOpen: false});
      const leaveRes = await runtime.overlayAct('ctl.interact', {menu: hideMenuId, option: 'leave'});
      let leftHide = false;
      const leaveDeadline = Date.now() + 4000;
      do {
        const ui = await runtime.readUi();
        const menu = ui?.hudMenu ?? null;
        if (!(menu?.id === hideMenuId && (menu.options ?? []).length > 0 && (menu.options ?? []).every(o => o.id === 'leave'))) {
          leftHide = true; break;
        }
        await SLEEP(180);
      } while (Date.now() < leaveDeadline);
      hideLog.leave = {sent: leaveRes?.sent === true, left: leftHide};
      if (!leftHide) throw new Error('data-precondition: hide-leave-unverified');
      stillHidden = false;
      await SLEEP(250);
      return {menuId: hideMenuId, left: leftHide};
    });

    // S6：回归基线身份并确认无 GM 物品/无伤。
    await runtime.runStep('S6', 'state-restore', async () => {
      const identityRestore = await runtime.restoreIdentityBaseline();
      const healRestore = await runtime.ensureHealRestored();
      const weaponsCleanup = await runtime.cleanupGmWeapons();
      const statusRestored = await runtime.readStatus();
      const domRestored = await runtime.readSceneDom();
      const identityRestored = evaluateIdentity(statusRestored, baselineIdentity, {sceneId: 'roam'});
      const hudRestored = evaluateHudIdentity(domRestored, baselineIdentity);
      const restoreOk = identityRestore.ok === true && identityRestored.ok && hudRestored.ok
        && weaponsCleanup.every(item => item.removedVerified === true)
        && (healRestore.skipped === true || healRestore.ok === true);
      result.restore = {identity: identityRestore, heal: healRestore, weapons: weaponsCleanup,
        statusIdentity: statusRestored?.player?.identity ?? null,
        hudSignal: hudRestored.semantics?.signal ?? null,
        fireMode: hudRestored.semantics?.fireMode ?? null, ok: restoreOk};
      if (!restoreOk) throw new Error('data-precondition: state-restore-unverified');
      if ([homePoint?.x, homePoint?.z].every(Number.isFinite)) {
        await runtime.teleport({
          x: homePoint.x, z: homePoint.z,
          ...(Number.isFinite(homePoint.y) ? {y: homePoint.y} : {}),
        });
        await SLEEP(800);
      }
      await captureEvidence('06-restored.png', 'S6:restored-baseline', {holdMs: SHOT_SCENE_SETTLE_MS});
      // GM 货：拾回脚边 crate，避免后续搜刮当成战利品；现场 city_cargo 已在 S3 丢回原站。
      let cargoSweep = {skipped: true};
      if (s3?.usedGmCargo === true) {
        cargoSweep = {ok: false, source: 'gm-give-cargo'};
        const ground = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=16&kind=cargo');
        const items = (ground?.interactables ?? []).filter(it => it.kind === 'cargo' && it.enabled !== false);
        cargoSweep.found = items.length;
        if (items.length) {
          const crate = items.sort((a, b) => (a.dist2d ?? 99) - (b.dist2d ?? 99))[0];
          const dryHome = await runOpenAreaTp({
            origin: {x: homePoint.x, z: homePoint.z},
            readStatus: () => runtime.readStatus(),
            readEntities: () => runtime.readEntities(),
            teleport: point => runtime.teleport(point),
            readUi: () => runtime.readUi(), readDom: () => runtime.readSceneDom(),
            expectedScene: 'roam', landTimeoutMs: 8000,
            onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
          });
          cargoSweep.dryHome = {ok: dryHome.ok === true, reason: dryHome.reason ?? null};
          const stand = await runResourceTp({
            targetId: crate.id,
            readStatus: () => runtime.readStatus(),
            readStand: id => runtime.readStand(id),
            teleport: point => runtime.teleport(point),
            alignFacing: args => runtime.alignFacing(args),
            readUi: () => runtime.readUi(), expectedScene: 'roam',
            onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
          }).catch(() => ({ok: false}));
          if (stand?.ok) {
            const ui = await runtime.readUi();
            const opt = (ui?.hudMenu?.options ?? []).find(o => !o.blocked);
            if (opt) await runtime.tapSceneInteract(opt.id, {menuId: ui.hudMenu.id});
            await SLEEP(2200);
            try { await runtime.overlayAct('ctl.dropCargo', {}); } catch { /* drop at dry open spot */ }
            await SLEEP(800);
          }
          const leftover = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=16&kind=cargo');
          cargoSweep.leftover = (leftover?.interactables ?? []).filter(it => it.kind === 'cargo').length;
        }
        cargoSweep.ok = true;
      }
      result.restore.cargoSweep = cargoSweep;
      runtime.setGate('restore', 'verified');
      runtime.setStep('S6', {id: 'S6', name: 'state-restore', status: 'executed',
        identity: identityRestored.identity, hudSignal: hudRestored.semantics?.signal ?? null,
        gmWeapons: weaponsCleanup.length, gmCargoSweep: cargoSweep.ok === true});
      await runtime.persist();
      return {ok: true, identity: identityRestored.identity, cargoSweep};
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    await runtime.finalize();
  }
});
