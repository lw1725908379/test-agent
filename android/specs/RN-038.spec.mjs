/*
 * RN-038 Android：主城普通游客在警局前台选「开始执勤」→ 真实触控选一档装备并确认
 * → 身份转为执勤警察，配发装备/警车到位，教程外个人装备被暂存。
 *
 * 产品源码（只读 D:/codes/redname）：
 * - 前台菜单 `core/systems/police/index.ts:2544-2594` deskOptions（duty/equip/salary/
 *   stash/speak；civilian 的 duty 文案为「开始执勤」，done 分支 openPanel("policeEquip")）。
 * - 入职 `police/index.ts:2773-2830` joinPolice/startDuty：保存 ownEquip/ownInv、
 *   outfit 整套替换 + issueKit + refillAmmo、setIdentity("police")、issuePatrolCar。
 * - 装备面板 `ui-mobile/panels/policeEquip.ts:165` + `ui-components/mobile/police/
 *   police-equip-view/index.ts:288-295`：`[data-rn-component="police-equip-view"]`、
 *   `[data-rn-component="loadout-card"][data-preset]`、`.rn-pev-action-slot[data-action-kind="primary"]`。
 * - 数据 `core/data/police.ts:367-372` PRESETS patrol 配发 dp9_mk1/bag_legendary/belt_1 + police_car_1。
 * - 配车条件/时序：`police/index.ts:2833-2835` startDuty 仅在 deskCarSpot 有空位时
 *   `issuePatrolCar`；`patrolCars.ts:129` 要求 shift + patrolCarBlock。PC ROW-216 第 2 次
 *   诊断（经验 1739）已记录「配车实体异步同步」，故 S4 用有界轮询等 QA entities 投影，
 *   超时按数据前置记 limitation，不把设计内无停车位误判为产品缺陷。
 *
 * 移动端口径：无 E 键。世界菜单/装备面板全部用真实触控（`tapSceneInteract` / `tapRect`）。
 * 身份权威判据 = QA `/__qa/status` player.identity（`location.ts:4197 syncPlayer`）；
 * 配发装备/警车 = 装备面板 preset 卡 + 投影的 weaponSlots 与 QA vehicles（不读 window.__game）。
 *
 * GM：本用例不发放任何物品/金钱。若账号已在执勤（police + 装备面板可打开），
 * 直接复用为「已完成开始执勤」并在 result 记录 reused；否则走产品前台入职。
 * 清理：若本轮由 civilian 入职，finally 走产品结束执勤（前台 duty → 确认）恢复 civilian；
 * 结束执勤失败只记录残留，不伪造恢复。
 * 断点：S1 进城步行、S2 前台菜单、S3 装备选择与确认、S4 身份/配发回读。
 * 结果含中文业务 frontendDisplay（由 assert.json 合同与 displayBuilder 派生），不伪造通过。
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {evaluateIdentity} from '../flows/hud-semantics.mjs';
import {evaluateDeskMenu, evaluateEquipPanel} from '../flows/police-desk.mjs';
import {claimPendingSalary, closePanel, ensureAmbientClear, preparePoliceDesk, tapDeskRow, tapRect, waitPanels} from '../flows/police-desk-stage.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-038.assert.json'), 'utf8'));
const CASE_ID = 'RN-038';
const SHOTS = ['01-desk-menu.png', '02-equip-panel.png', '03-on-duty.png'];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', desk: 'verified', deskMenu: 'verified', equipPanel: 'verified',
  onDuty: 'verified', issuedGear: 'verified', cleanup: 'verified', screenshots: 'verified',
});

function describeDisplay(result) {
  const g = result.gates || {};
  const bad = String(result.reason || '').slice(0, 100);
  const state = ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed';
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status: state, message: `${fail}${bad ? `（${bad}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.onFoot === 'verified', '已进入迈阿密并归一为步行状态', '进城或步行前置未完成'),
    step(g.deskMenu === 'verified', '已与警局前台交互并读到开始执勤菜单项', '前台菜单未验证'),
    step(g.equipPanel === 'verified', '已在装备面板选中一档并点击确认', '装备选择或确认未验证'),
    step(g.onDuty === 'verified' && g.issuedGear === 'verified', '身份已转为执勤警察且配发装备/警车到位', '入职后身份或配发未验证'),
  ];
}
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

test('RN-038 警局前台开始执勤并选择装备', async ({}, info) => {
  test.setTimeout(600_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '警局前台开始执勤并选装备', module: '07 警察执勤与执法',
    scope: 'police-desk-join-duty', info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'deskMenu'], ['A2', 'equipPanel'], ['A3', 'onDuty'], ['A4', 'issuedGear'], ['A5', 'cleanup']],
    shotNames: SHOTS, displayBuilder,
  });
  const result = runtime.result;
  const joinedThisRun = {value: false};
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    await runtime.runStep('S1', 'city-on-foot', async () => {
      await runtime.dismissBlockingPanels();
      await runtime.setIdentityBaseline();
      // No extra open-area TP here: the single setup teleport is
      // preparePoliceDesk's validated stand TP in S2. S1 only waits for the
      // entered city character to be stably on foot before that move.
      const onFootWait = await runtime.waitFor(async () => {
        const s = await runtime.readStatus().catch(() => null);
        const p = s?.player;
        const ok = s?.ok === true && s.scene?.locId === 'roam'
          && p?.grounded === true && p?.swimming === false && p?.inVehicle === false;
        return {ok, status: s};
      }, {timeoutMs: 8000, pollMs: 200, label: 'city-on-foot-stable'});
      if (!onFootWait.ok) throw new Error('data-precondition: city-on-foot-unverified');
      const status = onFootWait.status.status;
      const identity = evaluateIdentity(status, runtime.baseline.identity, {sceneId: 'roam'});
      if (!identity.ok) throw new Error(identity.status === 'oracle-invalid'
        ? `oracle-invalid: ${identity.reasons[0]}` : 'biz-fail: baseline-identity-mismatch');
      result.entry = {locId: status.scene.locId, identity: identity.identity};
      runtime.setGate('entry', 'verified'); runtime.setGate('onFoot', 'verified');
      runtime.setStep('S1', {id: 'S1', name: 'city-on-foot', status: 'executed'});
      return result.entry;
    });

    await runtime.runStep('S2', 'desk-menu-start-duty', async () => {
      let desk = await preparePoliceDesk(runtime);
      if (!desk.ok) {
        result.deskProbe = desk;
        throw new Error(`${desk.status}: ${desk.reason}`);
      }
      runtime.setGate('desk', 'verified');
      let identityNow = (await runtime.readStatus())?.player?.identity ?? null;
      const dutyRow = desk.menu.options.find(option => option.id === 'duty') ?? null;
      if (identityNow === 'civilian' && dutyRow?.blocked) {
        const claimed = await claimPendingSalary(runtime);
        if (!claimed.ok) throw new Error(`${claimed.status}: ${claimed.reason}`);
        desk = await preparePoliceDesk(runtime);
        if (!desk.ok) throw new Error(`${desk.status}: ${desk.reason}`);
        identityNow = (await runtime.readStatus())?.player?.identity ?? null;
      }
      const alreadyOnDuty = identityNow === 'police';
      const verdict = evaluateDeskMenu(desk.prepared.ui, {expect: alreadyOnDuty
        ? {duty: 'end', equip: true, salary: false}
        : {duty: 'start'}});
      if (!verdict.ok) throw new Error(`${verdict.status}: ${verdict.reasons[0]}`);
      result.desk = {id: desk.desk.id, menuId: desk.menu.id, identity: identityNow,
        options: verdict.options, reusedDuty: alreadyOnDuty};
      runtime.setGate('deskMenu', 'verified');
      await runtime.takeScreenshot(SHOTS[0], '警局前台菜单', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S2', {id: 'S2', name: 'desk-menu', status: 'executed', reusedDuty: alreadyOnDuty});
      return {deskId: desk.desk.id, menuId: desk.menu.id, alreadyOnDuty};
    });

    await runtime.runStep('S3', 'equip-select-and-confirm', async () => {
      if (result.desk?.reusedDuty === true) {
        // Already on duty: open the equip panel through the product `equip` row
        // so the panel path is still exercised, then close without switching.
        await tapDeskRow(runtime, {menuId: result.desk.menuId, deskId: result.desk.id, optionId: 'equip'});
      } else {
        await tapDeskRow(runtime, {menuId: result.desk.menuId, deskId: result.desk.id, optionId: 'duty'});
      }
      const opened = await waitPanels(runtime, ['policeEquip'], {timeoutMs: 8000});
      if (!opened.ok) throw new Error('data-precondition: police-equip-panel-not-open');
      const panel = evaluateEquipPanel(opened.dom, {preset: 'patrol'});
      if (!panel.ok) throw new Error(`${panel.status}: ${panel.reasons[0]}`);
      result.equipPanel = {preset: panel.card.preset, confirmDisabled: panel.confirm.disabled === true};
      runtime.setGate('equipPanel', 'verified');
      await runtime.takeScreenshot(SHOTS[1], '警用装备选择面板', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      const picked = await tapRect(runtime, panel.card.selectRect, opened.dom.viewport);
      if (!picked.ok) throw new Error(`env-block: ${picked.reason}`);
      const refreshed = await runtime.waitFor(async () => {
        const dom = await runtime.readSceneDom();
        const next = evaluateEquipPanel(dom, {preset: 'patrol'});
        return {ok: next.ok && next.card.selected === true, next, dom};
      }, {timeoutMs: 5000, pollMs: 160, label: 'equip-preset-selected'});
      if (!refreshed.ok) throw new Error('data-precondition: equip-preset-not-selected');
      if (result.desk?.reusedDuty === true) {
        const closed = await closePanel(runtime, 'policeEquip');
        if (!closed.ok) throw new Error(`data-precondition: ${closed.reason}`);
        runtime.setStep('S3', {id: 'S3', name: 'equip-panel-verified', status: 'executed', switched: false});
        return {switched: false};
      }
      const confirmed = await tapRect(runtime, refreshed.status.next.confirm.rect, refreshed.status.dom.viewport);
      if (!confirmed.ok) throw new Error(`env-block: ${confirmed.reason}`);
      joinedThisRun.value = true;
      const onDuty = await runtime.waitIdentity('police', {timeoutMs: 12_000});
      if (!onDuty.ok) throw new Error('biz-fail: identity-not-police-after-join');
      const ambient = await ensureAmbientClear(runtime);
      if (!ambient.ok) throw new Error(`${ambient.status}: ${ambient.reason}`);
      result.join = {confirmed: true};
      runtime.setStep('S3', {id: 'S3', name: 'equip-confirm', status: 'executed'});
      return {switched: true};
    });

    await runtime.runStep('S4', 'on-duty-state', async () => {
      const status = await runtime.readStatus();
      const identity = evaluateIdentity(status, 'police', {sceneId: 'roam'});
      if (!identity.ok) throw new Error(identity.status === 'oracle-invalid'
        ? `oracle-invalid: ${identity.reasons[0]}` : 'biz-fail: not-on-duty-after-join');
      runtime.setGate('onDuty', 'verified');
      const dom = await runtime.readSceneDom();
      const slots = dom.weaponSlots ?? [];
      const primaryFilled = slots.some(slot => slot.empty === false);
      if (!primaryFilled) throw new Error('oracle-invalid: issued-weapon-slot-unexposed');
      // PC ROW-216 第 2 次诊断（经验 1739）：配车实体异步同步，入职后立即读一次
      // QA entities 会误报「未发警车」。按 PC waitPoliceState 口径有界轮询等实体投影。
      const vehicleQuery = '?includeInteractables=false&includeContainers=false&includeVehicles=true&limit=64';
      const patrolWait = await runtime.waitFor(async () => {
        const vehicles = await runtime.readEntities(vehicleQuery);
        if (vehicles?.ok !== true) return {ok: false, reason: 'vehicles-unexposed'};
        const car = (vehicles.vehicles ?? []).find(v =>
          /police|patrol/i.test(String(v.defId ?? '')) || v.owner === 'police') ?? null;
        return car ? {ok: true, patrolCar: car} : {ok: false, reason: 'patrol-car-not-synced'};
      }, {timeoutMs: 12000, pollMs: 300, label: 'patrol-car-sync'});
      if (!patrolWait.ok) {
        // 源码：startDuty 仅在 deskCarSpot(loc, shift) 有空位时 issuePatrolCar
        // (police/index.ts:2833-2835, patrolCars.ts:129)；无停车位是设计内数据前置，
        // 不是产品缺陷，保留 limitation 不洗绿、不改 A4 断言。
        result.issuedLimitation = {reason: 'patrol-car-slot-unavailable', samples: patrolWait.samples,
          label: patrolWait.label, evidence: 'police/index.ts:2833-2835 + patrolCars.ts:129'};
        throw new Error('data-precondition: patrol-car-slot-unavailable');
      }
      const patrolCar = patrolWait.status.patrolCar;
      result.issued = {identity: identity.identity, weaponSlots: slots.map(slot => ({slot: slot.slot, empty: slot.empty})),
        patrolCar: {id: patrolCar.id, defId: patrolCar.defId}};
      runtime.setGate('issuedGear', 'verified');
      await runtime.takeScreenshot(SHOTS[2], '已转为执勤警察', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S4', {id: 'S4', name: 'on-duty-issued', status: 'executed'});
      return result.issued;
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    runtime.registerCleanupHook(async () => {
      if (joinedThisRun.value !== true) return {ok: true, skipped: true, reason: 'duty-not-joined-this-run'};
      const status = await runtime.readStatus().catch(() => null);
      if (status?.player?.identity !== 'police') return {ok: true, skipped: true, reason: 'already-civilian'};
      const desk = await preparePoliceDesk(runtime).catch(() => ({ok: false}));
      if (!desk.ok) return {ok: false, reason: 'end-duty-desk-unavailable'};
      await tapDeskRow(runtime, {menuId: desk.menu.id, deskId: desk.desk.id, optionId: 'duty'}).catch(() => null);
      const dialog = await waitPanels(runtime, ['policeDuty'], {timeoutMs: 6000}).catch(() => ({ok: false}));
      if (!dialog.ok) return {ok: false, reason: 'end-duty-dialog-unavailable'};
      const confirm = dialog.dom?.policeDuty?.confirm;
      if (!confirm?.rect) return {ok: false, reason: 'end-duty-confirm-unexposed'};
      await tapRect(runtime, confirm.rect, dialog.dom.viewport).catch(() => null);
      const restored = await runtime.waitIdentity('civilian', {timeoutMs: 10_000});
      result.cleanup = {restored: restored.ok};
      return {ok: restored.ok, reason: restored.ok ? null : 'end-duty-not-confirmed'};
    });
    await runtime.finalize();
  }
});
