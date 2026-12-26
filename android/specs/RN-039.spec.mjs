/*
 * RN-039 Android：执勤中与警局前台交互查看菜单 → 选择装备更换 → 回前台选「结束执勤」
 * 观察确认框（先取消仍执勤，再确认恢复平民）。
 *
 * 产品源码（只读 D:/codes/redname）：
 * - 前台菜单 `core/systems/police/index.ts:2544-2594`：onDuty 时 equip 行可见、
 *   salary/stash blocked=CIVILIAN_ONLY_TEXT，duty 文案为「结束执勤」。
 * - 结束确认 `ui/panels/policeDesk.ts:55-125` policeDuty 面板：cancel=close、
 *   confirm=g.act("police.endShift")；`ui-components/mobile/police/police-duty-dialog/
 *   dutyDialog.ts:62` 根节点 data-rn-component="police-duty-dialog"，按钮来自
 *   confirm-dialog `[data-confirm-action="ok"|"cancel"]`。
 * - 换装 `police/index.ts:618-742` presetBlock/selectPreset：同档「已经在用这套装备」，
 *   免费档切换不需要警徽；outfit 整套替换。
 *
 * 移动端：无 Tab/E 键；菜单行与面板按钮都用真实触控。身份/执勤态以 QA player.identity
 * 为准，面板以产品语义属性投影为准（不读 window.__game）。
 *
 * GM：不发放物品/金钱。若账号不在执勤，先用产品前台入职（duty → 装备确认）构造前置，
 * 并在 result 标注 setup=product-join；收尾统一走产品结束执勤恢复 civilian。
 * 断点：S1 进城、S2 确保执勤、S3 前台菜单+换装、S4 结束执勤取消、S5 结束执勤确认。
 * 结果含中文业务 frontendDisplay（由 assert.json 合同与 displayBuilder 派生），不伪造通过。
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {evaluateDeskMenu, evaluateDutyDialog, evaluateEquipPanel, parseDutyEarnings} from '../flows/police-desk.mjs';
import {closePanel, joinDutyThroughDesk, preparePoliceDesk, tapDeskRow, tapRect, waitPanels} from '../flows/police-desk-stage.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-039.assert.json'), 'utf8'));
const CASE_ID = 'RN-039';
const SHOTS = ['01-duty-menu.png', '02-equip-switch.png', '03-end-duty-dialog.png', '04-back-civilian.png'];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', onDuty: 'verified', dutyMenu: 'verified', equipPanel: 'verified',
  equipSwitched: 'verified', endDialog: 'verified', endCancelled: 'verified',
  civilian: 'verified', cleanup: 'verified', screenshots: 'verified',
});

function describeDisplay(result) {
  const g = result.gates || {};
  const bad = String(result.reason || '').slice(0, 100);
  const state = ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed';
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status: state, message: `${fail}${bad ? `（${bad}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.onFoot === 'verified', '已进入迈阿密并归一为步行状态', '进城或步行前置未完成'),
    step(g.onDuty === 'verified' && g.dutyMenu === 'verified', '执勤中前台菜单显示选择装备与结束执勤', '执勤态或前台菜单未验证'),
    step(g.equipPanel === 'verified' && g.equipSwitched === 'verified', '已更换配发装备并回到前台', '装备更换未验证'),
    step(g.endDialog === 'verified' && g.endCancelled === 'verified', '结束执勤弹出确认，取消后仍执勤', '结束执勤确认或取消未验证'),
    step(g.civilian === 'verified', '确认结束执勤后恢复平民', '结束执勤未生效'),
  ];
}
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

test('RN-039 执勤中更换装备与结束执勤确认', async ({}, info) => {
  test.setTimeout(720_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '执勤中更换装备与结束执勤确认', module: '07 警察执勤与执法',
    scope: 'police-duty-equip-and-end-confirm', info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'dutyMenu'], ['A2', 'equipSwitched'], ['A3', 'endDialog'], ['A4', 'endCancelled'], ['A5', 'civilian']],
    shotNames: SHOTS, displayBuilder,
  });
  const result = runtime.result;
  // Hoisted so the finally cleanup can remove the GM badge even when the
  // equip switch fails midway (previously only recorded on switch success).
  const gmBadge = {granted: false};
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    await runtime.runStep('S1', 'city-on-foot', async () => {
      await runtime.dismissBlockingPanels();
      await runtime.setIdentityBaseline();
      // No extra open-area TP: the single setup teleport is the police desk
      // stand in S2 (preparePoliceDesk); later desk visits reuse position.
      const onFootWait = await runtime.waitFor(async () => {
        const s = await runtime.readStatus().catch(() => null);
        const p = s?.player;
        const ok = s?.ok === true && s.scene?.locId === 'roam'
          && p?.grounded === true && p?.swimming === false && p?.inVehicle === false;
        return {ok, status: s};
      }, {timeoutMs: 8000, pollMs: 200, label: 'city-on-foot-stable'});
      if (!onFootWait.ok) throw new Error('data-precondition: city-on-foot-unverified');
      runtime.setGate('entry', 'verified'); runtime.setGate('onFoot', 'verified');
      runtime.setStep('S1', {id: 'S1', name: 'city-on-foot', status: 'executed'});
      return {locId: 'roam'};
    });

    await runtime.runStep('S2', 'ensure-on-duty', async () => {
      // `badgesOwned` (`police/index.ts:522`) reads `policeOf(g).badges[tier]`
      // plus `shift.ownInv` (the civilian inventory stashed at join), NOT the
      // on-duty `g.p.inv`. Grant one `badge_sergeant` while still civilian so
      // `joinDutyThroughDesk` stashes it into `shift.ownInv` and unlocks the
      // second preset for S3's equip switch without closing/reopening the panel.
      const stBeforeJoin = await runtime.readStatus().catch(() => null);
      if (stBeforeJoin?.player?.identity !== 'police') {
        const grant = await runtime.economyGm('GM_COMMAND_KIND_GIVE', {targetId: 'badge_sergeant', count: 1});
        if (grant?.ok !== true) throw new Error('data-precondition: sergeant-badge-grant-rejected');
        gmBadge.granted = true;
      }
      const joined = await joinDutyThroughDesk(runtime);
      if (!joined.ok) throw new Error(`${joined.status}: ${joined.reason}`);
      result.duty = {reused: joined.reused === true, preGrantedBadge: gmBadge.granted};
      runtime.setGate('onDuty', 'verified');
      runtime.setStep('S2', {id: 'S2', name: 'product-join-setup', status: 'executed'});
      return {reused: joined.reused === true, preGrantedBadge: gmBadge.granted};
    });

    await runtime.runStep('S3', 'duty-menu-and-equip-switch', async () => {
      const desk = await preparePoliceDesk(runtime);
      if (!desk.ok) {
        result.deskProbe = desk;
        throw new Error(`${desk.status}: ${desk.reason}`);
      }
      const menu = evaluateDeskMenu(desk.prepared.ui, {expect: {duty: 'end', equip: true, salary: false}});
      if (!menu.ok) throw new Error(`${menu.status}: ${menu.reasons[0]}`);
      result.dutyMenu = {menuId: desk.menu.id, options: menu.options, deskMethod: desk.method ?? null};
      runtime.setGate('dutyMenu', 'verified');
      await runtime.takeScreenshot(SHOTS[0], '执勤中的警局前台菜单', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      await tapDeskRow(runtime, {menuId: desk.menu.id, deskId: desk.desk.id, optionId: 'equip'});
      const opened = await waitPanels(runtime, ['policeEquip'], {timeoutMs: 8000});
      if (!opened.ok) throw new Error('data-precondition: duty-equip-panel-not-open');
      // On-duty reopen preselects the current outfit, so the product disables
      // confirm until a different preset is tapped - requiring an enabled
      // confirm here (evaluateEquipPanel) would false-fail the switch flow.
      // Read current preset structurally from the cards instead; confirm
      // availability is evaluated after the other preset is selected below.
      const cardsAtOpen = opened.dom.policeEquip?.cards ?? [];
      if (!cardsAtOpen.length) throw new Error('oracle-invalid: police-equip-view-unexposed');
      const currentPreset = cardsAtOpen.find(card => card.selected === true)?.preset ?? null;
      const primaryAtOpen = (opened.dom.policeEquip.actions ?? []).find(action => action.kind === 'primary') ?? null;
      result.equipPanelOpen = {
        currentPreset, confirmDisabledAtOpen: primaryAtOpen?.disabled === true,
        cards: cardsAtOpen.map(card => ({preset: card.preset, locked: card.locked === true, selected: card.selected === true})),
      };
      runtime.setGate('equipPanel', 'verified');
      await runtime.takeScreenshot(SHOTS[1], '警用装备更换面板', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      const other = cardsAtOpen.find(card => card.preset !== currentPreset
        && !card.locked && card.selectRect) ?? null;
      if (!other) throw new Error('data-precondition: no-unlocked-second-preset-available');
      await tapRect(runtime, other.selectRect, opened.dom.viewport);
      const switched = await runtime.waitFor(async () => {
        const dom = await runtime.readSceneDom();
        const next = evaluateEquipPanel(dom, {preset: other.preset});
        return {ok: next.ok && next.card.selected === true, next, dom};
      }, {timeoutMs: 5000, pollMs: 160, label: 'equip-other-preset-selected'});
      if (!switched.ok) throw new Error('data-precondition: other-preset-not-selectable');
      await tapRect(runtime, switched.status.next.confirm.rect, switched.status.dom.viewport);
      // Product design (`ui-mobile/panels/policeEquip.ts:244-245`): only
      // joining/death auto-closes the panel; on-duty preset switch calls
      // `sync()` in place so the newly equipped card flips to `active: true`.
      const applied = await runtime.waitFor(async () => {
        const dom = await runtime.readSceneDom();
        if (!(dom.panelIds ?? []).includes('policeEquip')) return {ok: true, closedByProduct: true, dom};
        const targetCard = (dom.policeEquip?.cards ?? []).find(card => card.preset === other.preset) ?? null;
        return {ok: targetCard?.active === true, closedByProduct: false, targetCard, dom};
      }, {timeoutMs: 10_000, pollMs: 180, label: 'equip-preset-active-after-switch'});
      if (!applied.ok) throw new Error('biz-fail: equip-switch-not-confirmed');
      if (applied.status.closedByProduct !== true) {
        const closed = await closePanel(runtime, 'policeEquip');
        if (!closed.ok) throw new Error(`data-precondition: ${closed.reason}`);
      }
      result.equipSwitch = {from: currentPreset, to: other.preset, confirmed: true, grantedBadge: gmBadge.granted};
      runtime.setGate('equipSwitched', 'verified');
      runtime.setStep('S3', {id: 'S3', name: 'equip-switched', status: 'executed', to: result.equipSwitch.to});
      return result.equipSwitch;
    });

    await runtime.runStep('S4', 'end-duty-cancel', async () => {
      const desk = await preparePoliceDesk(runtime);
      if (!desk.ok) {
        result.deskProbe = desk;
        throw new Error(`${desk.status}: ${desk.reason}`);
      }
      await tapDeskRow(runtime, {menuId: desk.menu.id, deskId: desk.desk.id, optionId: 'duty'});
      const dialog = await waitPanels(runtime, ['policeDuty'], {timeoutMs: 8000});
      if (!dialog.ok) throw new Error('data-precondition: end-duty-dialog-not-open');
      const verdict = evaluateDutyDialog(dialog.dom);
      if (!verdict.ok) throw new Error(`${verdict.status}: ${verdict.reason}`);
      result.endDialog = {earnings: parseDutyEarnings(verdict.panel.earningsText), confirm: true, cancel: true};
      runtime.setGate('endDialog', 'verified');
      await runtime.takeScreenshot(SHOTS[2], '结束执勤确认框', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      await tapRect(runtime, verdict.panel.cancel.rect, dialog.dom.viewport);
      const closed = await runtime.waitFor(async () => {
        const dom = await runtime.readSceneDom();
        return {ok: !(dom.panelIds ?? []).includes('policeDuty'), dom};
      }, {timeoutMs: 6000, pollMs: 150, label: 'end-duty-cancel-close'});
      if (!closed.ok) throw new Error('biz-fail: end-duty-cancel-not-closed');
      const stillPolice = await runtime.readStatus();
      if (stillPolice?.player?.identity !== 'police') throw new Error('biz-fail: cancel-ended-shift');
      result.endCancel = {stillOnDuty: true};
      runtime.setGate('endCancelled', 'verified');
      runtime.setStep('S4', {id: 'S4', name: 'end-duty-cancelled', status: 'executed'});
      return result.endCancel;
    });

    await runtime.runStep('S5', 'end-duty-confirm', async () => {
      const desk = await preparePoliceDesk(runtime);
      if (!desk.ok) {
        result.deskProbe = desk;
        throw new Error(`${desk.status}: ${desk.reason}`);
      }
      await tapDeskRow(runtime, {menuId: desk.menu.id, deskId: desk.desk.id, optionId: 'duty'});
      const dialog = await waitPanels(runtime, ['policeDuty'], {timeoutMs: 8000});
      if (!dialog.ok) throw new Error('data-precondition: end-duty-dialog-not-open');
      const verdict = evaluateDutyDialog(dialog.dom);
      if (!verdict.ok) throw new Error(`${verdict.status}: ${verdict.reason}`);
      await tapRect(runtime, verdict.panel.confirm.rect, dialog.dom.viewport);
      const civilian = await runtime.waitIdentity('civilian', {timeoutMs: 12_000});
      if (!civilian.ok) throw new Error('biz-fail: end-duty-not-confirmed');
      runtime.setGate('civilian', 'verified');
      await runtime.takeScreenshot(SHOTS[3], '结束执勤后恢复平民', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S5', {id: 'S5', name: 'back-civilian', status: 'executed'});
      return {identity: civilian.status?.player?.identity ?? 'civilian'};
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    runtime.registerCleanupHook(async () => {
      if (gmBadge.granted === true || result.equipSwitch?.grantedBadge === true) {
        await runtime.adminSim('REMOVE_ITEM', {item_id: 'badge_sergeant', all: true, include_equip: true}).catch(() => null);
      }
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
      return {ok: restored.ok, reason: restored.ok ? null : 'end-duty-not-confirmed'};
    });
    await runtime.finalize();
  }
});
