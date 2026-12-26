/*
 * RN-043 Android：执勤警察阵亡 → 失败屏倒计时结束 → 观察身份、装备与重生位置。
 * 期望：以警察身份在城内警局重生；个人装备保留，仅配发装备丢失。
 *
 * 产品源码（只读 D:/codes/redname）：
 * - 阵亡 `core/systems/police/index.ts:2889-2917` copDied：生成遗落包（配发 gear +
 *   当班补给）、deaths++、respawnAt=now+respawnDelay、清空配发槽与当班背包、
 *   shift.awaitingDeathLocation=true、restoreCopDeathScreen。
 * - 失败屏 `ui-mobile/hud.ts:1086-1133` playerDown(cause=death, locationChoiceIn)；
 *   `ui-components/mobile/hud/downed-overlay/result.ts:56-70` duty 分支：城市（冷却中
 *   unavailable）/ 全局地图 / 确认取消；城市按钮 ready 后走
 *   `police.chooseDeathLocation {dest:"city"}` → openPanel("policeEquip")。
 * - 重生 `police/index.ts:595-611` chooseCopDeathLocation、`:715-740` selectPreset
 *   （Death 模式，`respawnCop`）→ 警局门口重生、`refillAmmo`、toast「已在…门口重生」。
 * - 个人装备：`police/index.ts:312-329` restore 用 ownEquip/ownInv 归还，阵亡时不清
 *   ownEquip（copDied 只清 g.p.equip/g.p.inv 的配发副本）。
 *
 * 移动端：失败屏与装备面板都是产品 DOM（`data-rn-component="downed-overlay"` /
 * `police-equip-view`），本 spec 只使用产品面板投影与真实触控。
 * GM（仅 setup）：`SELF_DAMAGE` 把执勤警察打到倒地，再长按放弃（`ctl.giveUp`，
 * 800ms）走产品 `kill()` → `death` 总线 → `copDied`。`PLAYER_STATE dead` 只改
 * `alive`、不发 death、不掉装（`tools.ts:1194-1206`，`downed.test.ts:590-608`），禁止使用。
 * 清理：SPAWN_ENEMY clear、身份按基线恢复。
 * 断点：S1 执勤+个人物品标记、S2 阵亡、S3 失败屏选城、S4 选装备重生、S5 装备对账。
 * 结果含中文业务 frontendDisplay（由 assert.json 合同与 displayBuilder 派生），不伪造通过。
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {runOpenAreaTp} from '../flows/open-area-tp.mjs';
import {evaluateEquipPanel, evaluatePoliceDeath, evaluatePoliceDeathLoss} from '../flows/police-desk.mjs';
import {
  chooseDeathCity, joinDutyThroughDesk, killPoliceThroughProductDeath, tapRect, waitPanels,
} from '../flows/police-desk-stage.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-043.assert.json'), 'utf8'));
const CASE_ID = 'RN-043';
const SHOTS = ['01-on-duty.png', '02-death-screen.png', '03-respawned.png'];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', onDuty: 'verified', death: 'verified', deathScreen: 'verified',
  respawn: 'verified', identityKept: 'verified', personalKept: 'verified',
  issuedLost: 'verified', cleanup: 'verified', screenshots: 'verified',
});

function describeDisplay(result) {
  const g = result.gates || {};
  const bad = String(result.reason || '').slice(0, 100);
  const state = ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed';
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status: state, message: `${fail}${bad ? `（${bad}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.onDuty === 'verified', '已进入迈阿密并处于执勤警察状态', '执勤前置未完成'),
    step(g.death === 'verified' && g.deathScreen === 'verified', '执勤中阵亡并出现失败屏', '阵亡或失败屏未验证'),
    step(g.respawn === 'verified' && g.identityKept === 'verified', '经失败屏选择在城内警局重生且仍是警察', '重生或身份未验证'),
    step(g.personalKept === 'verified' && g.issuedLost === 'verified', '个人装备保留、仅配发装备丢失', '装备对账未验证'),
  ];
}
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

test('RN-043 执勤阵亡只丢配发装备并在警局重生', async ({}, info) => {
  test.setTimeout(900_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '执勤阵亡只丢配发装备', module: '07 警察执勤与执法',
    scope: 'police-death-respawn-gear-loss', info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'deathScreen'], ['A2', 'respawn'], ['A3', 'identityKept'], ['A4', 'personalKept'], ['A5', 'issuedLost']],
    shotNames: SHOTS, displayBuilder, godGuard: false,
  });
  const result = runtime.result;
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    await runtime.runStep('S1', 'on-duty-baseline', async () => {
      await runtime.dismissBlockingPanels();
      await runtime.setIdentityBaseline();
      const onFoot = await runOpenAreaTp({
        readStatus: () => runtime.readStatus(), readEntities: () => runtime.readEntities(),
        teleport: point => runtime.teleport(point), readUi: () => runtime.readUi(),
        readDom: () => runtime.readSceneDom(), expectedScene: 'roam',
        onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
      });
      if (!onFoot.ok) throw new Error(`${onFoot.status}: ${onFoot.reason}`);
      runtime.setGate('entry', 'verified'); runtime.setGate('onFoot', 'verified');
      const duty = await joinDutyThroughDesk(runtime);
      if (!duty.ok) throw new Error(`${duty.status}: ${duty.reason}`);
      runtime.setGate('onDuty', 'verified');
      const dom = await runtime.readSceneDom();
      const bagGrid = (dom.itemGrids ?? []).find(grid => grid.kind === 'bag') ?? null;
      const issuedWeapons = (dom.weaponSlots ?? []).filter(slot => slot.empty === false).map(slot => slot.slot);
      result.before = {issuedWeapons, bagSlots: bagGrid ? bagGrid.slots.filter(s => s.state === 'filled').length : null};
      await runtime.takeScreenshot(SHOTS[0], 'S1:on-duty', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S1', {id: 'S1', name: 'on-duty-baseline', status: 'executed'});
      return result.before;
    });

    await runtime.runStep('S2', 'police-death', async () => {
      const killed = await killPoliceThroughProductDeath(runtime);
      if (!killed.ok) throw new Error(`${killed.status}: ${killed.reason}`);
      runtime.setGate('death', 'verified');
      const afterDeath = await runtime.readSceneDom();
      const issuedAfterDeath = (afterDeath.weaponSlots ?? []).filter(slot => slot.empty === false).map(slot => slot.slot);
      const loss = evaluatePoliceDeathLoss({
        identity: killed.status?.player?.identity ?? null,
        alive: killed.status?.player?.alive,
        issuedBefore: result.before?.issuedWeapons ?? [],
        issuedAfterDeath,
        downedCause: killed.overlay?.cause ?? null,
      });
      result.deathLoss = {issuedAfterDeath, verdict: loss};
      if (!loss.ok) throw new Error(`${loss.status}: ${loss.reasons[0]}`);
      runtime.setGate('deathScreen', 'verified');
      runtime.setGate('issuedLost', 'verified');
      await runtime.takeScreenshot(SHOTS[1], 'S2:death-screen', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S2', {id: 'S2', name: 'death-screen', status: 'executed'});
      return {cause: killed.overlay?.cause ?? null, issuedAfterDeath};
    });

    await runtime.runStep('S3', 'respawn-at-police-station', async () => {
      // Product path: death screen city button -> policeEquip (Death mode) -> confirm.
      const city = await chooseDeathCity(runtime);
      if (!city.ok) throw new Error(`${city.status}: ${city.reason}`);
      const equip = await waitPanels(runtime, ['policeEquip'], {timeoutMs: 20_000});
      if (!equip.ok) throw new Error('data-precondition: death-equip-panel-not-open');
      const panel = evaluateEquipPanel(equip.dom, {preset: 'patrol'});
      if (!panel.ok) throw new Error(`${panel.status}: ${panel.reasons[0]}`);
      await tapRect(runtime, panel.card.selectRect, equip.dom.viewport);
      const refreshed = await runtime.waitFor(async () => {
        const dom = await runtime.readSceneDom();
        const next = evaluateEquipPanel(dom, {preset: 'patrol'});
        return {ok: next.ok && next.card.selected === true, next, dom};
      }, {timeoutMs: 6000, pollMs: 160, label: 'death-preset-selected'});
      if (!refreshed.ok) throw new Error('data-precondition: death-preset-not-selected');
      await tapRect(runtime, refreshed.status.next.confirm.rect, refreshed.status.dom.viewport);
      const alive = await runtime.waitFor(async () => {
        const status = await runtime.readStatus();
        return {ok: status?.player?.alive === true, status};
      }, {timeoutMs: 30_000, pollMs: 400, label: 'respawned-alive'});
      if (!alive.ok) throw new Error('biz-fail: respawn-not-confirmed');
      runtime.setGate('respawn', 'verified');
      await runtime.takeScreenshot(SHOTS[2], 'S3:respawned', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S3', {id: 'S3', name: 'respawned', status: 'executed'});
      return {alive: true, locId: alive.status?.status?.scene?.locId ?? null};
    });

    await runtime.runStep('S4', 'identity-and-gear-reconcile', async () => {
      const status = await runtime.readStatus();
      const dom = await runtime.readSceneDom();
      const issuedAfter = (dom.weaponSlots ?? []).filter(slot => slot.empty === false).map(slot => slot.slot);
      const bagGrid = (dom.itemGrids ?? []).find(grid => grid.kind === 'bag') ?? null;
      const bagAfter = bagGrid ? bagGrid.slots.filter(s => s.state === 'filled').length : null;
      const verdict = evaluatePoliceDeath({
        identityBefore: 'police', identityAfter: status?.player?.identity ?? null,
        personalBefore: result.before?.bagSlots === null ? [] : ['personal-bag'],
        personalAfter: bagAfter === null ? []
          : (bagAfter >= (result.before?.bagSlots ?? 0) ? ['personal-bag'] : []),
        issuedBefore: result.before?.issuedWeapons ?? [],
        issuedAfter: issuedAfter,
        respawnLocId: status?.scene?.locId ?? null,
        deathLoss: result.deathLoss?.verdict?.ok === true,
        aliveAfter: status?.player?.alive === true,
      });
      result.after = {identity: status?.player?.identity ?? null, issuedWeapons: issuedAfter, bagSlots: bagAfter,
        verdict: {ok: verdict.ok, reasons: verdict.reasons}};
      if (!verdict.ok) throw new Error(`${verdict.status}: ${verdict.reasons[0]}`);
      runtime.setGate('identityKept', 'verified');
      runtime.setGate('personalKept', 'verified');
      runtime.setStep('S4', {id: 'S4', name: 'gear-reconciled', status: 'executed'});
      return result.after;
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    runtime.registerCleanupHook(async () => {
      const cleared = await runtime.adminSim('SPAWN_ENEMY', {clear: true}).catch(() => null);
      return {ok: cleared?.ok === true, reason: cleared?.ok === true ? null : 'gm-ai-clear-failed'};
    });
    await runtime.finalize();
  }
});
