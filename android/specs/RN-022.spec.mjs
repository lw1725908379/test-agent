/*
 * RN-022 Android 原子 spec：直达迈阿密主城步行开阔点 → 真实长按戴面具（fire 按钮 mask 模式）
 *  → 校验 maskUp 读条 → 读条完成转红名劫匪并记录「红名开播」提示 → 验证可持枪（GM 发枪并回读）
 *  与可搜刮（实时查询容器资源点 → 交互点后撤半步面向 TP → 目标菜单可用）→ 移除 GM 武器并回归基线。
 *
 * 产品口径（源码实读）：
 * - 移动端无键盘 T：ui-mobile/touchui/gestures.ts fireMode：平民且 canMaskUp 时开火键模式为 mask
 *   （data-mode="mask"），render/touch/pad.ts 长按约 0.4s（MASK_HOLD_MS）触发 tap("maskUp") →
 *   g.act("player.becomeCriminal") → player.ts maskUp 3s 读条（MASK_UP_SEC=3），done 时
 *   putOnMask → setIdentity(criminal) 并 toast「你戴上了面具：红名开播！...」。
 * - 身份权威判据：QA /__qa/status player.identity（location.ts:4197 ch.faction=p.identity）。
 * - 读条判据：/__qa/ui action {active,kind,t,dur,progress}（qaReadonlyDiag getUiState action）。
 * - 可持枪：身份转 criminal 后武器槽解锁（hud.ts updateWeaponSlot: locked = identity==='civilian'），
 *   fire 按钮 mode 转为 fire；若账号无武器，GM economy.gm.apply(GM_COMMAND_KIND_WEAPON) 发一把
 *   dp9_mk1 验证真实槽位/选中，收尾必须 scene.sim.apply REMOVE_ITEM include_equip=true 移除并回读。
 * - 可搜刮：/__qa/entities 实时查询容器资源点 → /__qa/stand?id= 取 nearestPoint/stand/radius →
 *   computeBackstepStand 以交互点后撤半步生成 TP 点 → Admin TP → 真实触控面向 → hudMenu
 *   inter:<id> 存在非 blocked 选项（红名允许搜刮）。
 * - 收尾：finally/finalize 清理 GM 武器 → 恢复基线身份（civilian）→ 回读 QA/DOM。
 * - 开阔点 TP 后可能弹出 `policeBackup` kind=recruit（「警局招募巡警」）。S1 落地后、S2 找戴面具键前
 *   dismissBlockingPanels。maskUp dur=3s：02 用 settleMs=0 在读条刚起时拍，避免默认 800ms+screencap
 *   饿死 QA；开播 toast 在等待读条完成的循环里采集，不依赖结束后单帧 DOM。
 * - 断点续跑（仅 debug 包 + RN_ANDROID_DEBUG_RESUME=1）：S1（进城归一）、S2（戴面具读条完成+红名
 *   提示，时序耦合合为同一步骤）、S3（红名持枪与可搜刮）、S4（状态回归）经 runtime.runStep 记录
 *   状态/坐标/朝向/截图；重跑时确认设备在 Unity 同场景位置或 TP 回保存坐标并恢复朝向后再执行
 *   未完成步骤（跳过步骤的门与证据来源写入 result.debugResume，不伪造通过）。
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {runOpenAreaTp} from '../flows/open-area-tp.mjs';
import {runResourceTp, selectResourceTargets, normalizeStandSnapshot} from '../flows/resource-tp.mjs';
import {
  evaluateIdentity, evaluateHudIdentity, classifyHudSemantics, evaluateMaskUpActive, isActionIdle,
  evaluateHudActionDom, findControl,
} from '../flows/hud-semantics.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-022.assert.json'), 'utf8'));
const CONTRACT = DOC.frontendDisplay;
const CASE_ID = 'RN-022';
const SHOTS = ['01-start.png', '02-maskup.png', '03-criminal.png', '04-weapon-loot.png', '05-restored.png'];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', maskAction: 'verified', maskDone: 'verified', prompt: 'verified',
  weapon: 'verified', loot: 'verified', restore: 'verified', screenshots: 'verified', cleanup: 'verified',
});
const SLEEP = ms => new Promise(resolve => setTimeout(resolve, ms));

function describeDisplay(result) {
  const g = result.gates || {};
  const bad = String(result.reason || '').slice(0, 100);
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status: ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed', message: `${fail}${bad ? `（${bad}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.onFoot === 'verified', '已直达迈阿密并归一为步行开阔点', '进城或步行开阔点前置未完成'),
    step(g.maskAction === 'verified', '已长按戴面具按钮进入 maskUp 读条且动作时长满足要求', '戴面具读条未开始或动作时长不足'),
    step(g.maskDone === 'verified' && g.prompt === 'verified', '读条完成转为红名劫匪并记录红名开播提示', '读条完成身份切换或开播提示未通过'),
    step(g.weapon === 'verified' && g.loot === 'verified', '红名可持枪且可搜刮（容器菜单可用、GM 武器已移除）', '红名持枪或搜刮权限校验未通过'),
    step(g.restore === 'verified', 'GM 生成武器已移除、身份与生命回归基线', '收尾状态回归未通过'),
  ];
}
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

test('RN-022 长按戴面具转为红名劫匪并验证提示、持枪与搜刮权限', async ({}, info) => {
  test.setTimeout(600_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '按T戴面具转为红名劫匪', module: '04 主城进入与身份切换',
    scope: 'city-maskup-redname-prompt-weapon-loot',
    info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'maskAction'], ['A2', 'maskDone'], ['A3', 'prompt'], ['A4', 'weapon'], ['A5', 'loot'], ['A6', 'restore']],
    shotNames: SHOTS, displayBuilder,
  });
  const result = runtime.result;
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    // S1：找空地（实时查询实体/车辆）并归一为步行开阔点，要求平民 HUD 语义。
    await runtime.runStep('S1', 'city-entry', async () => {
      const hint = await runtime.dismissHintCards();
      result.hint = hint;
      await runtime.heal();
      await SLEEP(400);
      const teleportOnce = async point => {
        const first = await runtime.teleport(point);
        if (first?.ok === true) return first;
        await SLEEP(450);
        return runtime.teleport(point);
      };
      const runOnFoot = () => runOpenAreaTp({
        readStatus: () => runtime.readStatus(),
        readEntities: () => runtime.readEntities(),
        teleport: point => teleportOnce(point),
        readUi: () => runtime.readUi(),
        readDom: () => runtime.readSceneDom(),
        requireHud: dom => {
          const verdict = evaluateHudIdentity(dom, 'civilian');
          return {ok: verdict.ok, reason: verdict.reasons?.[0] ?? null};
        },
        expectedScene: 'roam', onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
      });
      let onFoot = await runOnFoot();
      if (!onFoot.ok && /economy-action-locked|action_rejected|open-area-tp-rejected|detention-/.test(String(onFoot.reason ?? ''))) {
        const renewed = await runtime.renewCitySession({why: 'open-area-tp-rejected'});
        result.citySessionRenew = renewed;
        if (!renewed.ok) throw new Error(`data-precondition: city-session-renew-failed:${renewed.reason ?? 'unknown'}`);
        await runtime.heal();
        await SLEEP(400);
        onFoot = await runOnFoot();
      }
      result.onFoot = {ok: onFoot.ok, status: onFoot.status, reason: onFoot.reason ?? null,
        candidate: onFoot.candidate ?? null, evidence: onFoot.evidence ?? null,
        renewed: result.citySessionRenew?.ok === true};
      if (!onFoot.ok) throw new Error(`${onFoot.status}: ${onFoot.reason}`);
      const panelsAfterTp = await runtime.dismissBlockingPanels();
      result.hintAfterTp = panelsAfterTp;
      let statusBefore = await runtime.readStatus();
      if (statusBefore?.player?.identity === 'criminal') {
        await runtime.setIdentity('civilian');
        await runtime.waitIdentity('civilian');
        statusBefore = await runtime.readStatus();
      }
      const identityBefore = evaluateIdentity(statusBefore, 'civilian', {sceneId: 'roam'});
      if (!identityBefore.ok) throw new Error(identityBefore.status === 'oracle-invalid'
        ? `oracle-invalid: ${identityBefore.reasons[0]}` : 'biz-fail: mask-start-identity-not-civilian');
      runtime.setGate('onFoot', 'verified');
      runtime.setStep('S1', {id: 'S1', name: 'city-entry', status: 'executed', onFoot: onFoot.candidate ?? null});
      await runtime.takeScreenshot('01-start.png', 'S1:open-area-on-foot', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {onFoot: onFoot.candidate ?? null, identity: identityBefore.identity};
    });

    // S2：真实长按 fire 按钮（mask 模式 0.4s 触发 maskUp）→ 校验读条 → 读条完成转红名并记录提示。
    await runtime.runStep('S2', 'maskup-complete', async () => {
      await runtime.dismissBlockingPanels();
      const ready = await runtime.waitFor(async () => {
        const dom = await runtime.readSceneDom();
        const fire = findControl(dom, 'fire');
        return {ok: Boolean(fire && fire.mode === 'mask'), fire, fireMode: fire?.mode ?? null};
      }, {timeoutMs: 5000, pollMs: 180, label: 'mask-button-ready'});
      const fireControl = ready.status?.fire ?? null;
      result.maskButton = {ok: ready.ok, samples: ready.samples, fireMode: fireControl?.mode ?? null};
      if (!fireControl) throw new Error('oracle-invalid: fire-control-unexposed');
      if (fireControl.mode !== 'mask') throw new Error('data-precondition: mask-button-mode-unavailable');
      await runtime.holdControl('fire', 650);
      const upWait = await runtime.waitFor(async () => {
        const ui = await runtime.readUi();
        const verdict = evaluateMaskUpActive(ui);
        return {ok: verdict.ok, verdict, ui};
      }, {timeoutMs: 3000, pollMs: 120, label: 'maskup-start'});
      const maskUp = upWait.status?.verdict ?? null;
      result.maskUp = {ok: upWait.ok, action: maskUp?.action ?? null, reasons: maskUp?.reasons ?? [],
        samples: upWait.samples, fireMode: fireControl.mode};
      if (!upWait.ok || !maskUp?.ok) throw new Error(`data-precondition: maskup-not-started`);
      runtime.setGate('maskAction', 'verified');
      runtime.setStep('S2', {id: 'S2', name: 'maskup-read', status: 'executed',
        kind: maskUp.action.kind, dur: maskUp.action.dur, t: maskUp.action.t});
      // 02 的 adb screencap 会占 USB 2–5s，toast 常在读条结束瞬间出现；
      // 截图与 QA 轮询并行，避免等 PNG 传完才采「已成红名」提示。
      const shot02 = runtime.takeScreenshot('02-maskup.png', 'S2:maskup-active', {
        verified: true, unityPid: runtime.devicePid, sceneTokenBound: true, settleMs: 0, faceOpen: false,
      });

      // 等待读条结束 → 身份转 criminal + HUD 红名语义 + 红名开播提示（循环里采 toast）。
      let statusDone = null, uiDone = null, domDone = null;
      const seenToasts = new Set();
      const doneDeadline = Date.now() + 8000;
      do {
        try { uiDone = await runtime.readUi(); } catch { uiDone = null; }
        try { statusDone = await runtime.readStatus(); } catch { statusDone = null; }
        try { domDone = await runtime.readSceneDom(); } catch { domDone = null; }
        for (const text of domDone?.toasts ?? []) seenToasts.add(text);
        const idle = isActionIdle(uiDone) === true;
        const criminal = statusDone?.player?.identity === 'criminal';
        const hudReady = evaluateHudIdentity(domDone, 'criminal').ok === true;
        const actionOff = evaluateHudActionDom(domDone, {expectOn: false}).ok === true;
        // QA identity/action can flip before HUD fireMode/tacticalRole catch up
        // (frontend 104334: criminal+idle at ~1.5s, HUD still 戴面具 → mask-complete-state-unexpected).
        if (idle && criminal && hudReady && actionOff) break;
        await SLEEP(160);
      } while (Date.now() < doneDeadline);
      await shot02;
      if (!domDone) {
        try { domDone = await runtime.readSceneDom(); } catch { domDone = {toasts: []}; }
      }
      for (const text of domDone.toasts ?? []) seenToasts.add(text);
      const identityDone = evaluateIdentity(statusDone, 'criminal', {sceneId: 'roam'});
      const hudDone = evaluateHudIdentity(domDone, 'criminal');
      const hudActionDom = evaluateHudActionDom(domDone, {expectOn: false});
      const actionIdleDone = isActionIdle(uiDone) === true;
      const maskDoneOk = actionIdleDone && identityDone.ok && hudDone.ok && hudActionDom.ok;
      result.maskDone = {
        identity: identityDone,
        hud: {signal: hudDone.semantics?.signal ?? null, fireMode: hudDone.semantics?.fireMode ?? null,
          weaponSlots: hudDone.semantics?.weaponSlots ?? null, tacticalRole: hudDone.semantics?.tacticalRole ?? null},
        actionIdle: actionIdleDone, hudAction: hudActionDom,
        toasts: [...seenToasts],
        promptObserved: seenToasts.size > 0,
      };
      if (!maskDoneOk) throw new Error(identityDone.ok ? `biz-fail: mask-complete-state-unexpected` : `biz-fail: mask-identity-${identityDone.identity ?? 'unknown'}`);
      runtime.setGate('maskDone', 'verified');
      if (seenToasts.size > 0) runtime.setGate('prompt', 'verified');
      runtime.setStep('S3', {id: 'S3', name: 'maskup-complete', status: 'executed',
        identity: identityDone.identity, actionIdle: actionIdleDone, toasts: seenToasts.size});
      await runtime.takeScreenshot('03-criminal.png', 'S3:redname-identity', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      if (seenToasts.size === 0) throw new Error('data-precondition: redname-prompt-toast-not-observed');
      return {identity: identityDone.identity, toasts: [...seenToasts]};
    });

    // S3：红名可持枪（GM 发枪验证真实持枪）与可搜刮（容器菜单可用）。
    const s3 = await runtime.runStep('S3', 'criminal-weapon-loot', async () => {
      await runtime.dismissBlockingPanels();
      // S4a：可持枪（武器槽解锁 + GM 发枪验证真实持枪，收尾移除）。
      const domBeforeWeapon = await runtime.readSceneDom();
      const slotsBefore = domBeforeWeapon.weaponSlots ?? [];
      const weaponBaselineEmpty = slotsBefore.length > 0 && slotsBefore.every(s => s.empty === true);
      let gmWeapon = {granted: false, skipped: true, reason: 'existing-weapon'};
      if (weaponBaselineEmpty) gmWeapon = await runtime.grantGmWeapon('dp9_mk1');
      if (gmWeapon.granted && !gmWeapon.visible) throw new Error('data-precondition: gm-weapon-not-visible');
      let domWeapon = await runtime.readSceneDom();
      let slotsNow = domWeapon.weaponSlots ?? [];
      if (slotsNow.length && slotsNow.some(s => !s.empty) && slotsNow.every(s => !s.selected)) {
        const slot = slotsNow.find(s => !s.empty && s.rect);
        if (slot) {
          const pt = runtime.physicalPointFromRect(slot.rect, domWeapon.viewport);
          if (pt.ok) {
            await runtime.tapPhysical(pt.x, pt.y);
            await SLEEP(500);
            domWeapon = await runtime.readSceneDom();
            slotsNow = domWeapon.weaponSlots ?? [];
          }
        }
      }
      const statusWeapon = await runtime.readStatus();
      const identityWeapon = evaluateIdentity(statusWeapon, 'criminal', {sceneId: 'roam'});
      const hudWeapon = classifyHudSemantics(domWeapon);
      const weaponOk = identityWeapon.ok && hudWeapon.ok && hudWeapon.signal === 'criminal'
        && hudWeapon.fireMode !== 'mask' && hudWeapon.weaponSlots.allLocked === false
        && hudWeapon.weaponSlots.emptyCount < hudWeapon.weaponSlots.count
        && hudWeapon.weaponSlots.selectedCount >= 1;
      result.weapon = {identity: identityWeapon, hud: {signal: hudWeapon.signal, fireMode: hudWeapon.fireMode,
        weaponSlots: hudWeapon.weaponSlots}, gmWeapon, baselineEmpty: weaponBaselineEmpty, ok: weaponOk};
      if (!weaponOk) throw new Error('biz-fail: criminal-weapon-permission-unverified');
      runtime.setGate('weapon', 'verified');

      // S4b：可搜刮——实时查询容器资源点 → 后撤半步面向 TP → 目标菜单存在非 blocked 选项。
      const entities = await runtime.readEntities();
      if (entities.ok !== true) throw new Error('oracle-invalid: qa-entities-unexposed');
      const excludedKinds = new Set(['exit', 'door', 'hide_object', 'city_cargo', 'parking', 'vehicle_terminal']);
      const containers = (entities.containers ?? []).filter(c => c.enabled !== false && c.hidden !== true
        && !excludedKinds.has(c.kind) && c.emptyOrSearched !== true);
      const candidates = selectResourceTargets({ok: true, containers, interactables: []});
      const lootAttempts = [];
      let lootAccepted = null;
      for (const candidate of candidates.slice(0, 10)) {
        let snap = null;
        try { snap = normalizeStandSnapshot(await runtime.readStand(candidate.id)); } catch { snap = null; }
        // canInteract/blockReason「离目标太远」是当前远距站位投影，不能当 TP 前否决。
        if (!snap?.ok) {
          lootAttempts.push({id: candidate.id, kind: candidate.kind, skipped: `stand:${snap?.reason ?? 'unavailable'}`});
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
        if (!tp.ok) {
          lootAttempts.push({id: candidate.id, kind: candidate.kind, ok: false, status: tp.status, reason: tp.reason});
          continue;
        }
        const uiLoot = await runtime.readUi();
        const menu = uiLoot?.hudMenu ?? null;
        const usable = (menu?.options ?? []).find(o => !o.blocked && o.missingTool !== true) ?? null;
        const record = {id: candidate.id, kind: candidate.kind, ok: Boolean(menu && menu.id === `inter:${candidate.id}` && usable),
          menuId: menu?.id ?? null, options: (menu?.options ?? []).map(o => ({id: o.id, blocked: o.blocked, missingTool: o.missingTool})),
          plan: tp.plan, face: {ok: tp.face?.ok === true, status: tp.face?.status ?? null},
          landing: tp.landing?.evidence ?? null};
        lootAttempts.push(record);
        if (record.ok) { lootAccepted = {candidate, tp, menu, usable}; break; }
      }
      result.loot = {candidateCount: candidates.length, attempts: lootAttempts, ok: Boolean(lootAccepted),
        accepted: lootAccepted ? {id: lootAccepted.candidate.id, kind: lootAccepted.candidate.kind,
          menuId: lootAccepted.menu.id, optionId: lootAccepted.usable.id,
          plan: lootAccepted.tp.plan, landing: lootAccepted.tp.landing?.evidence ?? null,
          face: lootAccepted.tp.face?.evidence?.final ?? null} : null};
      if (!lootAccepted) throw new Error('data-precondition: loot-target-or-menu-unavailable');
      runtime.setGate('loot', 'verified');
      runtime.setStep('S4', {id: 'S4', name: 'criminal-weapon-loot', status: 'executed',
        identity: identityWeapon.identity, weaponSelected: hudWeapon.weaponSlots.selectedCount,
        lootTarget: lootAccepted.candidate.id, lootMenuId: lootAccepted.menu.id, lootOption: lootAccepted.usable.id});
      await runtime.takeScreenshot('04-weapon-loot.png', 'S4:criminal-weapon-loot', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      await runtime.persist();
      return {weaponBaselineEmpty, lootTarget: lootAccepted.candidate.id, lootMenuId: lootAccepted.menu.id};
    });

    // S4：移除 GM 武器 + 恢复基线身份，回读确认。
    await runtime.runStep('S4', 'state-restore', async () => {
      const weaponsCleanup = await runtime.cleanupGmWeapons();
      const identityRestore = await runtime.restoreIdentityBaseline();
      const healRestore = await runtime.ensureHealRestored();
      const statusRestored = await runtime.readStatus();
      const domRestored = await runtime.readSceneDom();
      const identityRestored = evaluateIdentity(statusRestored, runtime.baseline.identity, {sceneId: 'roam'});
      const weaponsOk = weaponsCleanup.every(item => item.removedVerified === true);
      const slotsRestored = domRestored.weaponSlots ?? [];
      const weaponSlotsRestored = !s3.weaponBaselineEmpty
        || (slotsRestored.length > 0 && slotsRestored.every(s => s.empty === true));
      const restoreOk = weaponsOk && weaponSlotsRestored && identityRestore.ok && identityRestored.ok
        && (healRestore.skipped === true || healRestore.ok === true);
      result.restore = {weapons: weaponsCleanup, identity: identityRestore,
        statusIdentity: statusRestored?.player?.identity ?? null,
        hud: {fireMode: domRestored.controls?.find(c => c.id === 'fire')?.mode ?? null,
          weaponSlots: slotsRestored.map(s => ({slot: s.slot, empty: s.empty, locked: s.locked}))},
        ok: restoreOk};
      if (!restoreOk) throw new Error('data-precondition: state-restore-unverified');
      runtime.setGate('restore', 'verified');
      runtime.setStep('S5', {id: 'S5', name: 'state-restore', status: 'executed',
        identity: statusRestored.player?.identity ?? null, weaponsRemoved: weaponsCleanup.length,
        weaponSlotsEmpty: slotsRestored.every(s => s.empty === true)});
      await runtime.takeScreenshot('05-restored.png', 'S5:restored-baseline', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      await runtime.persist();
      return {ok: true, identity: statusRestored.player?.identity ?? null};
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    await runtime.finalize();
  }
});
