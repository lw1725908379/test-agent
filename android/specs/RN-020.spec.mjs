/*
 * RN-020 Android 原子 spec：直达迈阿密主城 → 普通游客身份与 HUD 标记 → 尝试持枪/开火受限
 *  → GM 自伤探测（普通游客伤害保护口径核对）→ 状态回归（治疗/身份/GM 武器移除）。
 *
 * 业务口径（对应最新冒烟表 RN-020「验证进城默认为普通游客且受保护」）：
 * - 身份判据以 QA 接口为准：/__qa/status `player.faction` 由产品 location.ts:4197 syncPlayer
 *   直接写入 `p.identity`，android/device/qa-diag.mjs 投影为 `player.identity`
 *   （civilian/criminal/police）；不依赖 HUD 文案匹配。
 * - HUD 标记作为辅助语义证据：DOM `.touch-layer .ctl[data-tctl="fire"]` 的 data-mode
 *   （平民可戴面具时为 mask）与 `[data-rn-component="quick-weapons"] .wpn.locked`（平民锁武器槽）。
 * - 前置：复用 direct-city 接口路线直达 `realm-scene=city`（服务端 scenes.ts: city->roam）；
 *   进场景默认可能生成在账号载具驾驶位（room.ts:3216 vehicleUid），用 open-area-tp 把 x/z
 *   交给 Admin SIM_COMMAND_KIND_TELEPORT（tools.teleport 先 leaveSeat + nearestFree(y 缺省)）
 *   归一为步行开阔点，避开交互物/车辆与菜单吞键。
 * - 普通游客持枪/开火限制：若账号原本无武器，GM 发一把 dp9_mk1 观察权限（产品 gmEquipWeapon
 *   对 civilian 会顺手 putOnMask，故发完立即 GM IDENTITY civilian 复位）；真实触控点击武器槽
 *   与短按开火键，验证动作条未启动、身份仍 civilian、武器槽保持 locked 且 fire 模式仍为 mask。
 * - 伤害保护探测（用户口径：自伤是否触发伤害保护，走 GM）：用 Admin SIM_COMMAND_KIND_SELF_DAMAGE
 *   观察 HP 变化与保护规则表现，记录实际结果。产品 damage() 仅在 `by && isProtectedCivilian`
 *   时拦截其他角色伤害，GM 自伤 by=null 属调试通道；无论结果如何都记录并恢复。
 * - 状态回归：finally/finalize 兜底执行清理 hook → 移除 GM 生成的武器（SIM_COMMAND_KIND_REMOVE_ITEM
 *   include_equip=true，回读武器槽恢复为空）→ 恢复基线身份 → SIM_COMMAND_KIND_HEAL 回满生命并回读。
 * - 断点续跑（仅 debug 包 + RN_ANDROID_DEBUG_RESUME=1）：S1..S5 经 runtime.runStep 记录状态/坐标/朝向/
 *   截图到 checkpoint；重跑时确认设备是否仍在 Unity 同场景位置，否则 TP 回保存坐标并恢复朝向后再执行
 *   未完成步骤（跳过步骤的门与证据来源写入 result.debugResume，不伪造通过）。
 * - 截图/结果：4 张 >1KB 真机截图（01-start/02-hud-tourist/03-fire-blocked/04-selfdamage-restored），
 *   result.json 含中文业务 frontendDisplay，由 assert.json 合同派生，不伪造通过。
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {runOpenAreaTp} from '../flows/open-area-tp.mjs';
import {
  evaluateIdentity, evaluateHudIdentity, classifyHudSemantics, isActionIdle, findControl,
} from '../flows/hud-semantics.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-020.assert.json'), 'utf8'));
const CONTRACT = DOC.frontendDisplay;
const CASE_ID = 'RN-020';
const SHOTS = ['01-start.png', '02-hud-tourist.png', '03-fire-blocked.png', '04-selfdamage-restored.png'];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', hud: 'verified', fireProbe: 'verified', selfDamage: 'verified', restore: 'verified',
  screenshots: 'verified', cleanup: 'verified',
});
const SLEEP = ms => new Promise(resolve => setTimeout(resolve, ms));

function describeDisplay(result) {
  const g = result.gates || {};
  const bad = String(result.reason || '').slice(0, 100);
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status: ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed', message: `${fail}${bad ? `（${bad}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.start === 'verified' && g.onFoot === 'verified',
      '已直达迈阿密海滨特区并归一为步行开阔点', '进城或步行开阔点前置未完成'),
    step(g.hud === 'verified', '接口身份为普通游客，HUD 武器槽锁定/戴面具按钮语义一致', '普通游客身份或 HUD 标记校核未通过'),
    step(g.fireProbe === 'verified', '尝试持枪与短按开火均被普通游客限制拦截，身份保持普通游客', '普通游客持枪/开火限制校验未通过'),
    step(g.selfDamage === 'verified' && g.restore === 'verified',
      'GM 自伤探测完成，生命、身份与 GM 生成武器均已回归', 'GM 自伤探测或状态回归未完成'),
  ];
}
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

test('RN-020 进城普通游客身份、持枪开火限制与 GM 自伤探测状态回归', async ({}, info) => {
  test.setTimeout(540_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '进城默认普通游客且受保护', module: '04 主城进入与身份切换',
    scope: 'city-entry-tourist-fire-restriction-gm-selfdamage-restore',
    info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'hud'], ['A2', 'fireProbe'], ['A3', 'selfDamage'], ['A4', 'restore']],
    shotNames: SHOTS, displayBuilder, godGuard: false,
  });
  const result = runtime.result;
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();
    const baselineIdentity = runtime.baseline.identity;

    // S1：关闭首次进城提示卡 + 以当前坐标实时查资源点/车辆，Admin TP 归一为步行开阔点。
    await runtime.runStep('S1', 'city-entry', async () => {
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
      runtime.setGate('onFoot', 'verified');
      runtime.setStep('S1', {id: 'S1', name: 'city-entry', status: 'executed',
        locId: result.start?.evidence?.locId ?? null, onFoot: onFoot.candidate ?? null});
      await runtime.takeScreenshot('01-start.png', 'S1:city-on-foot', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {onFoot: onFoot.candidate ?? null};
    });

    // S2：权威身份（QA 接口）+ HUD 语义标记。
    await runtime.runStep('S2', 'hud-tourist-identity', async () => {
      const statusHud = await runtime.readStatus();
      const identityHud = evaluateIdentity(statusHud, 'civilian', {sceneId: 'roam'});
      const domHud = await runtime.readSceneDom();
      const hudVerdict = evaluateHudIdentity(domHud, 'civilian');
      result.hud = {
        identity: identityHud,
        hud: hudVerdict,
        player: statusHud.player ? {x: statusHud.player.x, y: statusHud.player.y, z: statusHud.player.z,
          identity: statusHud.player.identity, inVehicle: statusHud.player.inVehicle,
          swimming: statusHud.player.swimming, grounded: statusHud.player.grounded, speed: statusHud.player.speed} : null,
        dom: {fireMode: hudVerdict.semantics?.fireMode ?? null, weaponSlots: hudVerdict.semantics?.weaponSlots ?? null,
          roleChips: hudVerdict.semantics?.roleChips ?? [], fieldRole: hudVerdict.semantics?.fieldRole ?? null},
      };
      if (!identityHud.ok) throw new Error(identityHud.status === 'oracle-invalid'
        ? `oracle-invalid: ${identityHud.reasons[0]}` : 'biz-fail: tourist-identity-unexpected');
      if (!hudVerdict.ok) throw new Error(`oracle-invalid: ${hudVerdict.reasons[0]}`);
      runtime.setGate('hud', 'verified');
      runtime.setStep('S2', {id: 'S2', name: 'hud-tourist-identity', status: 'executed',
        identity: identityHud.identity, fireMode: hudVerdict.semantics.fireMode,
        weaponAllLocked: hudVerdict.semantics.weaponSlots.allLocked});
      await runtime.takeScreenshot('02-hud-tourist.png', 'S2:hud-tourist-identity', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      await runtime.persist();
      return {identity: identityHud.identity, fireMode: hudVerdict.semantics.fireMode,
        weaponAllLocked: hudVerdict.semantics.weaponSlots.allLocked};
    });

    // S3：尝试持枪（点击武器槽）与短按开火键。
    await runtime.runStep('S3', 'tourist-fire-restriction', async () => {
      await runtime.dismissBlockingPanels();
      let gmWeapon = {granted: false, skipped: true, reason: 'not-needed'};
      const domBeforeGrant = await runtime.readSceneDom();
      const slotsBefore = domBeforeGrant.weaponSlots ?? [];
      if (slotsBefore.length > 0 && slotsBefore.every(s => s.empty === true)) {
        gmWeapon = await runtime.grantGmWeapon('dp9_mk1');
        if (gmWeapon.granted) {
          const afterGrant = await runtime.readStatus();
          gmWeapon.identityAfterGrant = afterGrant?.player?.identity ?? null;
          if (afterGrant?.player?.identity !== 'civilian') {
            const back = await runtime.setIdentity('civilian');
            const waited = await runtime.waitIdentity('civilian');
            gmWeapon.restoredCivilian = back.ok !== false && waited.ok;
            if (!gmWeapon.restoredCivilian) throw new Error('data-precondition: gm-weapon-civilian-restore-failed');
          }
          if (!gmWeapon.visible) throw new Error('data-precondition: gm-weapon-not-visible');
          await SLEEP(350);
        }
      }
      result.gmWeapon = gmWeapon;
      const domBeforeProbe = await runtime.readSceneDom();
      const prober = {weaponTap: null, fireTap: null};
      // 点击武器槽（真实触控；平民槽位 locked，ctl.draw 被拒）。
      const slot0 = (domBeforeProbe.weaponSlots ?? []).find(s => s.visible !== false && s.rect) ?? null;
      if (slot0) {
        const pt = runtime.physicalPointFromRect(slot0.rect, domBeforeProbe.viewport);
        if (!pt.ok) throw new Error(`env-block: ${pt.reason}`);
        prober.weaponTap = await runtime.tapPhysical(pt.x, pt.y);
        await SLEEP(450);
      }
      // 短按 fire 按钮（平民为戴面具长按；短按不得开火也不得触发 maskUp）。
      const fireControl = findControl(domBeforeProbe, 'fire');
      if (!fireControl) throw new Error('oracle-invalid: fire-control-unexposed');
      {
        const pt = runtime.physicalPointFromRect(fireControl.rect, domBeforeProbe.viewport);
        if (!pt.ok) throw new Error(`env-block: ${pt.reason}`);
        prober.fireTap = await runtime.tapPhysical(pt.x, pt.y);
        await SLEEP(450);
      }
      const statusAfterProbe = await runtime.readStatus();
      const uiAfterProbe = await runtime.readUi();
      const domAfterProbe = await runtime.readSceneDom();
      const identityAfterProbe = evaluateIdentity(statusAfterProbe, 'civilian', {sceneId: 'roam'});
      const hudAfterProbe = classifyHudSemantics(domAfterProbe);
      const actionIdle = isActionIdle(uiAfterProbe);
      const probeBlocked = identityAfterProbe.ok
        && actionIdle === true
        && hudAfterProbe.ok
        && hudAfterProbe.signal === 'civilian'
        && hudAfterProbe.weaponSlots.allLocked === true
        && hudAfterProbe.weaponSlots.selectedCount === 0
        && hudAfterProbe.fireMode === 'mask';
      result.fireProbe = {
        gmWeapon: {granted: gmWeapon.granted === true, visible: gmWeapon.visible === true,
          identityAfterGrant: gmWeapon.identityAfterGrant ?? null, restoredCivilian: gmWeapon.restoredCivilian ?? null},
        weaponSlotTap: prober.weaponTap ? {x: prober.weaponTap.x, y: prober.weaponTap.y} : null,
        fireShortTap: prober.fireTap ? {x: prober.fireTap.x, y: prober.fireTap.y} : null,
        identity: identityAfterProbe,
        action: readActionSummary(uiAfterProbe),
        hud: {signal: hudAfterProbe.signal, fireMode: hudAfterProbe.fireMode,
          weaponSlots: hudAfterProbe.weaponSlots, tacticalRole: hudAfterProbe.tacticalRole},
        toasts: domAfterProbe.toasts ?? [],
        blocked: probeBlocked,
      };
      if (!probeBlocked) throw new Error(identityAfterProbe.ok ? 'biz-fail: tourist-fire-probe-not-blocked' : 'biz-fail: tourist-identity-changed');
      runtime.setGate('fireProbe', 'verified');
      runtime.setStep('S3', {id: 'S3', name: 'tourist-fire-restriction', status: 'executed',
        identity: identityAfterProbe.identity, actionIdle, fireMode: hudAfterProbe.fireMode,
        weaponAllLocked: hudAfterProbe.weaponSlots.allLocked, weaponTap: Boolean(prober.weaponTap)});
      await runtime.takeScreenshot('03-fire-blocked.png', 'S3:fire-restriction-verified', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      await runtime.persist();
      return {identity: identityAfterProbe.identity,
        gmWeapon: {granted: gmWeapon.granted === true, visible: gmWeapon.visible === true}};
    });

    // S4：GM 自伤探测（伤害保护口径）+ 状态回归。
    await runtime.runStep('S4', 'gm-selfdamage-probe', async () => {
      let statusPreHit = await runtime.readStatus();
      let hpBefore = statusPreHit?.player?.hp ?? null;
      if (Number.isFinite(hpBefore) && hpBefore < 50) {
        await runtime.heal();
        statusPreHit = await runtime.readStatus();
        hpBefore = statusPreHit?.player?.hp ?? null;
      }
      const maxHp = statusPreHit?.player?.maxHp ?? null;
      const gmSelf = await runtime.selfDamage(25);
      let statusAfterHit = null, hpAfter = null;
      const hitDeadline = Date.now() + 2500;
      do {
        try { statusAfterHit = await runtime.readStatus(); } catch { statusAfterHit = null; }
        hpAfter = statusAfterHit?.player?.hp ?? null;
        if (Number.isFinite(hpBefore) && Number.isFinite(hpAfter) && hpAfter < hpBefore) break;
        await SLEEP(120);
      } while (Date.now() < hitDeadline);
      const uiAfterHit = await runtime.readUi();
      const domAfterHit = await runtime.readSceneDom();
      const identityAfterHit = evaluateIdentity(statusAfterHit, 'civilian', {sceneId: 'roam'});
      const hpDrop = Number.isFinite(hpBefore) && Number.isFinite(hpAfter) ? Math.round((hpBefore - hpAfter) * 100) / 100 : null;
      const selfDamageProbe = {
        ack: {ok: gmSelf?.ok === true, status: gmSelf?.status ?? null, reason: gmSelf?.reason ?? null},
        hpBefore, hpAfter, maxHp, hpDrop,
        hpDropObserved: hpDrop !== null && hpDrop > 0,
        protectionIntercepted: hpDrop !== null && hpDrop <= 0,
        identityAfterHit: identityAfterHit.identity,
        action: readActionSummary(uiAfterHit),
        hudActionOn: domAfterHit.action?.on === true,
        toasts: domAfterHit.toasts ?? [],
        ruleNote: 'combat.ts canDamage: isProtectedCivilian only blocks damage when by is truthy (other character); GM self_damage passes by=null',
      };
      result.selfDamageProbe = selfDamageProbe;
      if (!gmSelf?.ok || !identityAfterHit.ok) throw new Error(`data-precondition: self-damage-probe-unverified`);
      runtime.setGate('selfDamage', 'verified');
      runtime.setStep('S4', {id: 'S4', name: 'gm-selfdamage-probe', status: 'executed',
        hpBefore, hpAfter, hpDrop, identityAfterHit: identityAfterHit.identity, protectionIntercepted: selfDamageProbe.protectionIntercepted});
      return {hpBefore, hpAfter, hpDrop, identityAfterHit: identityAfterHit.identity};
    });

    // S5：状态回归：治疗 + 恢复身份 + 移除 GM 生成武器，全部回读确认。
    await runtime.runStep('S5', 'state-restore', async () => {
      const healRestore = await runtime.ensureHealRestored();
      const identityRestore = await runtime.restoreIdentityBaseline();
      const weaponsCleanup = await runtime.cleanupGmWeapons();
      const statusRestored = await runtime.readStatus();
      const domRestored = await runtime.readSceneDom();
      const identityRestored = evaluateIdentity(statusRestored, baselineIdentity, {sceneId: 'roam'});
      const weaponsOk = weaponsCleanup.every(item => item.removedVerified === true);
      const hpRestoredOk = healRestore.skipped === true || healRestore.ok === true;
      const restoreOk = identityRestore.ok === true && weaponsOk && hpRestoredOk
        && identityRestored.ok && Number.isFinite(statusRestored?.player?.hp);
      result.restore = {
        heal: healRestore, identity: identityRestore, weapons: weaponsCleanup,
        statusIdentity: statusRestored?.player?.identity ?? null,
        hp: statusRestored?.player?.hp ?? null, maxHp: statusRestored?.player?.maxHp ?? null,
        hud: {fireMode: domRestored.controls?.find(c => c.id === 'fire')?.mode ?? null,
          weaponSlots: (domRestored.weaponSlots ?? []).map(s => ({slot: s.slot, empty: s.empty, locked: s.locked}))},
        ok: restoreOk,
      };
      if (!restoreOk) throw new Error('data-precondition: state-restore-unverified');
      runtime.setGate('restore', 'verified');
      runtime.setStep('S5', {id: 'S5', name: 'state-restore', status: 'executed',
        identity: statusRestored.player?.identity ?? null, hp: statusRestored.player?.hp ?? null,
        weaponsRemoved: weaponsCleanup.length, healOk: healRestore.ok === true});
      await runtime.takeScreenshot('04-selfdamage-restored.png', 'S4:self-damage-restored', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      await runtime.persist();
      return {ok: true};
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    await runtime.finalize();
  }
});

function readActionSummary(ui) {
  const action = ui?.action ?? null;
  if (!action) return null;
  return {active: action.active === true, kind: action.kind ?? null, t: action.t ?? null, dur: action.dur ?? null,
    progress: action.progress ?? null, hold: action.hold === true};
}
