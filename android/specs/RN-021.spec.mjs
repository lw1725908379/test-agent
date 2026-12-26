/*
 * RN-021 Android 原子 spec：直达迈阿密步行开阔点 → 真实长按戴面具进入 maskUp 读条
 *  → 读条中途用 Admin SIM_COMMAND_KIND_SELF_DAMAGE 模拟受击 → 读条取消、仍为普通游客
 *  → 未完成红名切换/未播放完成提示 → 治疗与身份状态回归。
 *
 * 产品口径（源码实读）：
 * - 移动端 fire 按钮平民 data-mode=mask，长按约 0.4s 触发 maskUp 3s 读条（player.ts maskAction）。
 * - 开阔点 TP 后产品可能弹出 `policeBackup` kind=recruit（「警局招募巡警」，
 *   ui-mobile/panels/police.ts:65 hideClose；recruitment.ts 未 answerRecruit 则 restoreBackupPanel
 *   会重开）。S1 落地后、S2 找戴面具键前必须 dismissBlockingPanels（close_panel 走取消，不点「确认转为警察」）。
 * - maskUp dur=3s。adb screencap 会饿死 QA（local1/2 mid-missed；local3 t=1.072 后拍 02 读条走完
 *   toast「已成红名」）。02 只在读条刚起来时拍（settleMs=0）；t>=1 后立刻 SELF_DAMAGE，中间禁止
 *   screencap/readStatus。若已变红名则 IDENTITY 回游客再长按。
 * - combat.ts actionInterrupt：maskUp 非致命受击立即中断（「受击，戴面具已中断」）；player.ts 仅
 *   在 done 才 putOnMask → setIdentity(criminal)，中断后 identity 保持 civilian。
 * - 自伤走 GM 调试通道（Admin scene.sim.apply SIM_COMMAND_KIND_SELF_DAMAGE {amount:25}，对应
 *   tests/flows/mask.mjs ROW-099 口径：中等进度受击打断、记录 HP/动作/身份、afterEach 回满）。
 * - 身份权威判据：QA /__qa/status player.identity；动作判据 /__qa/ui action；DOM 仅补充动作条与
 *   fire 模式语义。收尾必须 SIM_COMMAND_KIND_HEAL 回满并恢复基线身份（GM 无生成物品）。
 * - 断点续跑（仅 debug 包 + RN_ANDROID_DEBUG_RESUME=1）：S1（进城归一）、S2（戴面具读条+受击打断，
 *   两者时序耦合合为同一步骤）、S3（状态回归）经 runtime.runStep 持久化状态/坐标/朝向/截图；
 *   重跑时确认设备在 Unity 同场景位置或 TP 回保存坐标并恢复朝向，只执行未完成步骤
 *   （跳过步骤的门与证据来源写入 result.debugResume，不伪造通过）。
 * - 结果：result.json 含中文业务 frontendDisplay（由 assert.json 合同与 displayBuilder 派生），不伪造通过。
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {runOpenAreaTp} from '../flows/open-area-tp.mjs';
import {
  evaluateIdentity, evaluateHudIdentity, evaluateMaskUpActive, isActionIdle,
  evaluateHudActionDom, readQaAction, findControl,
} from '../flows/hud-semantics.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-021.assert.json'), 'utf8'));
const CASE_ID = 'RN-021';
const SHOTS = ['01-start.png', '02-maskup.png', '03-interrupted.png', '04-restored.png'];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', maskAction: 'verified', interrupt: 'verified', stillCivilian: 'verified',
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
    step(g.maskAction === 'verified', '已长按戴面具按钮进入 maskUp 读条且动作时长满足要求', '戴面具读条未开始或动作时长不足'),
    step(g.interrupt === 'verified', '读条中途 GM 自伤命中并立即打断 maskUp 读条', '读条打断或受击校验未通过'),
    step(g.stillCivilian === 'verified', '中断后仍为普通游客，未播放红名完成切换', '中断后身份或提示状态不符'),
    step(g.restore === 'verified', '生命已回满且身份恢复基线状态', '收尾治疗或身份回归未通过'),
  ];
}
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

test('RN-021 戴面具读条受击打断：读条取消、仍普通游客、状态回归', async ({}, info) => {
  test.setTimeout(720_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '戴面具读条被打断', module: '04 主城进入与身份切换',
    scope: 'city-maskup-interrupted-selfdamage-restore',
    info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'maskAction'], ['A2', 'interrupt'], ['A3', 'stillCivilian'], ['A4', 'restore']],
    shotNames: SHOTS, displayBuilder, godGuard: false,
  });
  const result = runtime.result;
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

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
      if (!onFoot.ok && /economy-action-locked|action_rejected|detention-/.test(String(onFoot.reason ?? ''))) {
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
      // TP 后招募弹窗会盖住 HUD；S1 截图前关掉，避免 01 拍到「警局招募巡警」。
      const panelsAfterTp = await runtime.dismissBlockingPanels();
      result.hintAfterTp = panelsAfterTp;
      const statusBefore = await runtime.readStatus();
      const identityBefore = evaluateIdentity(statusBefore, 'civilian', {sceneId: 'roam'});
      if (!identityBefore.ok) throw new Error(identityBefore.status === 'oracle-invalid'
        ? `oracle-invalid: ${identityBefore.reasons[0]}` : 'biz-fail: mask-start-identity-not-civilian');
      runtime.setGate('onFoot', 'verified');
      runtime.setStep('S1', {id: 'S1', name: 'city-entry', status: 'executed', onFoot: onFoot.candidate ?? null});
      await runtime.takeScreenshot('01-start.png', 'S1:open-area-on-foot', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {onFoot: onFoot.candidate ?? null, identity: identityBefore.identity};
    });

    // S2：真实长按 fire(mask) 进入 maskUp 读条 → 读条中段 GM 自伤打断 → 仍普通游客。
    await runtime.runStep('S2', 'maskup-interrupt', async () => {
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
        fireMode: fireControl.mode, samples: upWait.samples};
      if (!upWait.ok || !maskUp?.ok) throw new Error('data-precondition: maskup-not-started');
      runtime.setGate('maskAction', 'verified');
      runtime.setStep('S2', {id: 'S2', name: 'maskup-read', status: 'executed',
        kind: maskUp.action.kind, dur: maskUp.action.dur, t: maskUp.action.t});
      await runtime.takeScreenshot('02-maskup.png', 'S2:maskup-active', {
        verified: true, unityPid: runtime.devicePid, sceneTokenBound: true, settleMs: 0, faceOpen: false,
      });

      const waitMid = async () => {
        const samples = [];
        const deadline = Date.now() + 2800;
        do {
          const ui = await runtime.readUi();
          const action = readQaAction(ui);
          samples.push({t: Number.isFinite(action?.t) ? action.t : null, active: action?.active === true,
            kind: action?.kind ?? null});
          if (action && action.active === true && action.kind === 'maskUp'
              && Number.isFinite(action.t) && action.t >= 1.0) return {ui, action, samples};
          await SLEEP(50);
        } while (Date.now() < deadline);
        return {ui: null, action: null, samples};
      };
      let midWait = await waitMid();
      let mid = midWait.action ? {ui: midWait.ui, action: midWait.action} : null;
      result.maskUpMidWait = {hit: Boolean(mid), samples: midWait.samples};
      if (!mid) {
        const st = await runtime.readStatus();
        if (st?.player?.identity === 'criminal') {
          await runtime.setIdentity('civilian');
          await runtime.waitIdentity('civilian');
        }
        await runtime.dismissBlockingPanels();
        const ready2 = await runtime.waitFor(async () => {
          const dom = await runtime.readSceneDom();
          const fire = findControl(dom, 'fire');
          return {ok: Boolean(fire && fire.mode === 'mask'), fireMode: fire?.mode ?? null};
        }, {timeoutMs: 4000, pollMs: 150, label: 'mask-button-ready-retry'});
        result.maskUpRetryReady = {ok: ready2.ok, fireMode: ready2.status?.fireMode ?? null,
          identityBefore: st?.player?.identity ?? null};
        if (ready2.ok) {
          await runtime.holdControl('fire', 650);
          const retryStart = await runtime.waitFor(async () => {
            const ui = await runtime.readUi();
            const verdict = evaluateMaskUpActive(ui);
            return {ok: verdict.ok, verdict, ui};
          }, {timeoutMs: 2500, pollMs: 80, label: 'maskup-start-retry'});
          result.maskUpRetry = {ok: retryStart.ok, action: retryStart.status?.verdict?.action ?? null,
            samples: retryStart.samples};
          if (retryStart.ok) {
            midWait = await waitMid();
            mid = midWait.action ? {ui: midWait.ui, action: midWait.action} : null;
            result.maskUpMidWaitRetry = {hit: Boolean(mid), samples: midWait.samples};
          }
        }
      }
      if (!mid) throw new Error('data-precondition: maskup-mid-window-missed');
      const hpBefore = 100, hpMax = 100;
      result.midAction = {kind: mid.action.kind, t: mid.action.t, dur: mid.action.dur, hpBefore, hpMax};
      const gmHit = await runtime.selfDamage(25);
      let statusAfter = null, uiAfter = null, hpAfter = null, domAfter = null;
      const hitDeadline = Date.now() + 3500;
      do {
        try { uiAfter = await runtime.readUi(); } catch { uiAfter = null; }
        try { statusAfter = await runtime.readStatus(); } catch { statusAfter = null; }
        try { domAfter = await runtime.readSceneDom(); } catch { domAfter = null; }
        hpAfter = statusAfter?.player?.hp ?? null;
        const idle = isActionIdle(uiAfter) === true;
        const toastsNow = domAfter?.toasts ?? [];
        const hudNow = evaluateHudActionDom(domAfter, {expectOn: false});
        const interruptedNow = hudNow.ok === true || hudNow.action?.error === true
          || toastsNow.some(text => /戴面具已中断/.test(String(text)));
        if (idle && interruptedNow) break;
        await SLEEP(90);
      } while (Date.now() < hitDeadline);
      if (!domAfter) {
        try { domAfter = await runtime.readSceneDom(); } catch { domAfter = null; }
      }
      const identityAfter = evaluateIdentity(statusAfter, 'civilian', {sceneId: 'roam'});
      const hudAfter = evaluateHudIdentity(domAfter, 'civilian');
      const actionIdle = isActionIdle(uiAfter) === true;
      const hudActionDom = evaluateHudActionDom(domAfter, {expectOn: false});
      const hpDrop = Number.isFinite(hpBefore) && Number.isFinite(hpAfter)
        ? Math.round((hpBefore - hpAfter) * 100) / 100 : null;
      const toasts = domAfter?.toasts ?? [];
      result.interruptProbe = {
        ack: {ok: gmHit?.ok === true, status: gmHit?.status ?? null, reason: gmHit?.reason ?? null},
        hpBefore, hpAfter, hpMax, hpDrop,
        actionIdle, hudAction: hudActionDom,
        identity: identityAfter,
        hud: {signal: hudAfter.semantics?.signal ?? null, fireMode: hudAfter.semantics?.fireMode ?? null,
          weaponSlots: hudAfter.semantics?.weaponSlots ?? null},
        toasts,
      };
      // QA action idle 是权威。打断后产品 HUD 会短暂留 error 读条（「受击，戴面具已中断」），
      // 不能把 action.on=true 当成未打断。
      const hudInterrupted = hudActionDom.ok === true || hudActionDom.action?.error === true
        || toasts.some(text => /戴面具已中断/.test(String(text)));
      const interruptOk = gmHit?.ok === true && actionIdle && hudInterrupted
        && identityAfter.ok && (hpDrop === null || hpDrop > 0);
      if (!interruptOk) throw new Error(identityAfter.ok ? 'data-precondition: maskup-interrupt-unverified' : 'biz-fail: maskup-interrupt-identity-changed');
      runtime.setGate('interrupt', 'verified');
      const stillCivilianOk = identityAfter.ok && hudAfter.ok && hudAfter.semantics.signal === 'civilian' && actionIdle;
      result.stillCivilian = {ok: stillCivilianOk, identity: identityAfter.identity,
        hudSignal: hudAfter.semantics?.signal ?? null, toasts};
      if (!stillCivilianOk) throw new Error('biz-fail: maskup-interrupt-not-civilian');
      runtime.setGate('stillCivilian', 'verified');
      runtime.setStep('S3', {id: 'S3', name: 'maskup-interrupted', status: 'executed',
        hpBefore, hpAfter, hpDrop, actionIdle, identity: identityAfter.identity, toasts: toasts.length});
      await runtime.takeScreenshot('03-interrupted.png', 'S3:maskup-interrupted', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      await runtime.persist();
      return {hpBefore, hpAfter, hpDrop, identity: identityAfter.identity};
    });

    // S3（收尾）：状态回归：回满生命 + 身份基线回读。
    await runtime.runStep('S3', 'state-restore', async () => {
      const healRestore = await runtime.ensureHealRestored();
      const identityRestore = await runtime.restoreIdentityBaseline();
      const statusRestored = await runtime.readStatus();
      const domRestored = await runtime.readSceneDom();
      const identityRestored = evaluateIdentity(statusRestored, runtime.baseline.identity, {sceneId: 'roam'});
      const healOk = healRestore.skipped === true || healRestore.ok === true;
      const restoreOk = healOk && identityRestore.ok === true && identityRestored.ok
        && isActionIdle(await runtime.readUi()) === true;
      result.restore = {heal: healRestore, identity: identityRestore,
        statusIdentity: statusRestored?.player?.identity ?? null,
        hp: statusRestored?.player?.hp ?? null, maxHp: statusRestored?.player?.maxHp ?? null,
        hud: {fireMode: domRestored.controls?.find(c => c.id === 'fire')?.mode ?? null,
          weaponSlots: (domRestored.weaponSlots ?? []).map(s => ({empty: s.empty, locked: s.locked}))},
        ok: restoreOk};
      if (!restoreOk) throw new Error('data-precondition: state-restore-unverified');
      runtime.setGate('restore', 'verified');
      runtime.setStep('S4', {id: 'S4', name: 'state-restore', status: 'executed',
        identity: statusRestored?.player?.identity ?? null, hp: statusRestored?.player?.hp ?? null,
        healOk: healRestore.ok === true});
      await runtime.takeScreenshot('04-restored.png', 'S4:state-restored', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      await runtime.persist();
      return {ok: true, identity: statusRestored?.player?.identity ?? null};
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    await runtime.finalize();
  }
});
