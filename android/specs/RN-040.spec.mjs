/*
 * RN-040 Android：执勤警察靠近投降/倒地的红名目标，真实触控「逮捕」完成上铐读条，
 * 目标进入被铐状态并出现收监入口。
 *
 * 产品源码（只读 D:/codes/redname）：
 * - 交互 `core/systems/police/index.ts:2644-2656` registerInteraction("police_prisoner")：
 *   仅 police 且有未铐 criminal、在 custody 距离内、目标 surrendered（联机）或倒地
 *   （单机）时给出 option id = DEFAULT_OPTION("use") 文案「逮捕」。
 * - 读条 `police/human.ts:172-187` startCuffing（dur=CUFF_SEC，kind=arrest，method=cuff）；
 *   完成 `human.ts:190-205` completeCuff → target.cuffed=true。
 * - 被铐后 `police/index.ts:2657-2688` police_cuffed 菜单：送监 jail / 处理行贿 bribe。
 * - 拘捕奖励 `police/human.ts:530` rewardArrest → pay("arrest") 计入 shift.earnings。
 *
 * 前置构造（GM 仅 setup）：`SPAWN_ENEMY {role:"camper"}` 生成红名 AI + `AI_CONTROL
 * freeze` 冻结；随后用产品 shout（`police.surrenderOrShout`）让目标投降，
 * 或直接用真实伤害令其倒地。两条路径都只构造前置，上铐本身必须真实触控。
 * 清理：`SPAWN_ENEMY {clear:true}` 清掉本轮 GM AI；身份按基线恢复。
 *
 * 移动端：无 E 键，`police_prisoner` 行用 `tapSceneInteract('use')`；QA 不投影
 * shift.earnings，拘捕奖励只记录收监入口是否出现 + 产品 toast 是否新增，不比对文案。
 * 断点：S1 进城执勤、S2 构造投降目标、S3 上铐读条、S4 被铐与收监入口。
 * 结果含中文业务 frontendDisplay（由 assert.json 合同与 displayBuilder 派生），不伪造通过。
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {prepareLiveInteractTarget, selectLiveInteractables} from '../flows/live-interact-stage.mjs';
import {cuffLiveTarget, joinDutyThroughDesk, policeIo, rejectBotBribeIfOpen, spawnSurrenderedTarget} from '../flows/police-desk-stage.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-040.assert.json'), 'utf8'));
const CASE_ID = 'RN-040';
const SHOTS = ['01-on-duty.png', '02-surrender-target.png', '03-cuffed.png'];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', onDuty: 'verified', target: 'verified', surrendered: 'verified',
  cuffAction: 'verified', cuffed: 'verified', jailEntry: 'verified',
  cleanup: 'verified', screenshots: 'verified',
});

function describeDisplay(result) {
  const g = result.gates || {};
  const bad = String(result.reason || '').slice(0, 100);
  const state = ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed';
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status: state, message: `${fail}${bad ? `（${bad}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.onDuty === 'verified', '已进入迈阿密并处于执勤警察状态', '执勤前置未完成'),
    step(g.target === 'verified' && g.surrendered === 'verified', '已定位红名目标并使其投降/倒地', '目标或投降态未验证'),
    step(g.cuffAction === 'verified' && g.cuffed === 'verified', '真实触控逮捕完成读条，目标进入被铐', '上铐读条或结果未验证'),
    step(g.jailEntry === 'verified', '被铐目标出现收监入口', '收监入口未验证'),
  ];
}
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

test('RN-040 对投降红名目标上铐拘捕', async ({}, info) => {
  test.setTimeout(720_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '对投降目标上铐拘捕', module: '07 警察执勤与执法',
    scope: 'police-cuff-surrendered-target', info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'target'], ['A2', 'surrendered'], ['A3', 'cuffAction'], ['A4', 'cuffed'], ['A5', 'jailEntry']],
    shotNames: SHOTS, displayBuilder,
  });
  const result = runtime.result;
  const gm = {spawned: false, targetId: null};
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    await runtime.runStep('S1', 'city-on-duty', async () => {
      await runtime.dismissBlockingPanels();
      await runtime.setIdentityBaseline();
      // No extra open-area TP: the single setup teleport is the police desk
      // stand inside joinDutyThroughDesk (preparePoliceDesk).
      const onFootWait = await runtime.waitFor(async () => {
        const s = await runtime.readStatus().catch(() => null);
        const p = s?.player;
        const ok = s?.ok === true && s.scene?.locId === 'roam'
          && p?.grounded === true && p?.swimming === false && p?.inVehicle === false;
        return {ok, status: s};
      }, {timeoutMs: 8000, pollMs: 200, label: 'city-on-foot-stable'});
      if (!onFootWait.ok) throw new Error('data-precondition: city-on-foot-unverified');
      runtime.setGate('entry', 'verified'); runtime.setGate('onFoot', 'verified');
      const duty = await joinDutyThroughDesk(runtime);
      if (!duty.ok) throw new Error(`${duty.status}: ${duty.reason}`);
      runtime.setGate('onDuty', 'verified');
      await runtime.takeScreenshot(SHOTS[0], '执勤警察状态就绪', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S1', {id: 'S1', name: 'city-on-duty', status: 'executed'});
      return {identity: 'police'};
    });

    await runtime.runStep('S2', 'spawn-surrendered-target', async () => {
      const spawned = await spawnSurrenderedTarget(runtime);
      gm.spawned = true;
      result.spawnProbe = spawned.probe ?? null;
      result.supportCops = (spawned.supportCops ?? []).map(cop => ({id: cop.id, dist2d: cop.dist2d ?? null}));
      result.entranceTp = spawned.entranceTp ?? null;
      if (!spawned.ok) throw new Error(`${spawned.status}: ${spawned.reason}`);
      const target = spawned.target;
      gm.targetId = target.id;
      result.target = {id: target.id, faction: target.faction, hp: target.hp};
      runtime.setGate('target', 'verified');
      result.surrender = {via: 'product-shout', surrendered: true, row: spawned.row, supportCops: result.supportCops};
      runtime.setGate('surrendered', 'verified');
      await runtime.takeScreenshot(SHOTS[1], '红名目标已投降', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S2', {id: 'S2', name: 'target-surrendered', status: 'executed', targetId: target.id});
      return {targetId: target.id};
    });

    await runtime.runStep('S3', 'cuff-cast', async () => {
      const cuff = await cuffLiveTarget(runtime);
      if (!cuff.ok) throw new Error(`${cuff.status}: ${cuff.reason}`);
      const offerCleared = await rejectBotBribeIfOpen(runtime);
      if (!offerCleared.ok) throw new Error(`${offerCleared.status}: ${offerCleared.reason}`);
      result.cuffTarget = {
        id: cuff.prisonerId, cuffedId: cuff.cuffed.id,
        bribeOfferRejected: offerCleared.skipped !== true,
        approach: cuff.approach ?? null,
      };
      runtime.setGate('cuffAction', 'verified');
      runtime.setGate('cuffed', 'verified');
      runtime.setStep('S3', {id: 'S3', name: 'cuff-cast-complete', status: 'executed'});
      return result.cuffTarget;
    });

    await runtime.runStep('S4', 'cuffed-and-jail-entry', async () => {
      const jail = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=64&kind=police_cuffed');
      const jailTarget = selectLiveInteractables(jail, {kinds: ['police_cuffed'], max: 4})[0] ?? null;
      if (!jailTarget) throw new Error('oracle-invalid: cuffed-interactable-unavailable');
      const jailPrepared = await prepareLiveInteractTarget({
        target: jailTarget, io: policeIo(runtime), expectedScene: 'roam', timeoutMs: 5000,
        menuPredicate: menu => menu.options.some(option => option?.id === 'jail'),
      });
      if (!jailPrepared.ok) throw new Error(`oracle-invalid: ${jailPrepared.reason}`);
      result.jail = {id: jailTarget.id, menuId: jailPrepared.ui.hudMenu.id,
        options: jailPrepared.ui.hudMenu.options.map(option => ({id: option.id, blocked: Boolean(option.blocked)}))};
      runtime.setGate('jailEntry', 'verified');
      await runtime.takeScreenshot(SHOTS[2], '目标已被铐', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S4', {id: 'S4', name: 'cuffed-with-jail-entry', status: 'executed'});
      return {cuffed: true, jailId: jailTarget.id};
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    runtime.registerCleanupHook(async () => {
      const cleared = gm.spawned ? await runtime.adminSim('SPAWN_ENEMY', {clear: true}).catch(() => null) : {ok: true};
      await runtime.heal().catch(() => null);
      return {ok: cleared?.ok === true, reason: cleared?.ok === true ? null : 'gm-ai-clear-failed'};
    });
    await runtime.finalize();
  }
});
