/*
 * RN-044 Android：非执勤平民与红名劫匪分别与警局前台交互，验证身份错误时菜单项被拦截：
 *   ① 红名不能与前台交谈或入职；
 *   ② 未执勤无「选择装备」；
 *   ③ 无待领奖励时「领取薪酬」置灰并提示。
 *
 * 产品源码（只读 D:/codes/redname）：
 * - 菜单生成 `core/systems/police/index.ts:2544-2594` deskOptions：
 *   `isServiceFactionAllowed("svc_police_desk", identity)` 决定 factionBlock；
 *   civilian 时 equip 行不渲染（`row.id === "equip"` 只在 onDuty 返回），
 *   salary blocked = copSalaryWaiting ? undefined : NO_SALARY_TEXT；
 *   masked（criminal）时 speak.blocked=TALK_REFUSED_TEXT、duty 取 joinPoliceBlock 的
 *   「戴着面具的人不能入职」。
 * - 拦截执行 `core/world/location.ts:3565-3570`：blocked 选项直接返回原因，不执行 done，
 *   因此不会打开 policeEquip/policeDuty/dialogue。
 * - 文案常量 `core/data/police.ts:222-251`。
 *
 * 移动端：真实触控每个被拦截的菜单行，并断言没有新面板打开；不比对文案原文，
 * 只断言 blocked 存在与面板差分（文案写入 result 供人读）。
 * GM（仅 setup）：identity=criminal / civilian 切换。清理：恢复基线身份。
 * 断点：S1 进城、S2 平民菜单、S3 平民领薪拦截、S4 红名菜单、S5 红名交谈/入职拦截。
 * 结果含中文业务 frontendDisplay（由 assert.json 合同与 displayBuilder 派生），不伪造通过。
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {runOpenAreaTp} from '../flows/open-area-tp.mjs';
import {evaluateBlockedDeskRow, evaluateDeskMenu} from '../flows/police-desk.mjs';
import {claimPendingSalary, preparePoliceDesk, tapDeskRow} from '../flows/police-desk-stage.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-044.assert.json'), 'utf8'));
const CASE_ID = 'RN-044';
const SHOTS = ['01-civilian-menu.png', '02-civilian-salary-blocked.png', '03-criminal-menu.png'];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', civilianMenu: 'verified', civilianNoEquip: 'verified',
  civilianSalaryBlocked: 'verified', criminalMenu: 'verified', criminalTalkBlocked: 'verified',
  criminalJoinBlocked: 'verified', cleanup: 'verified', screenshots: 'verified',
});

function describeDisplay(result) {
  const g = result.gates || {};
  const bad = String(result.reason || '').slice(0, 100);
  const state = ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed';
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status: state, message: `${fail}${bad ? `（${bad}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.civilianMenu === 'verified', '未执勤平民与前台交互读到菜单', '平民前台菜单未验证'),
    step(g.civilianNoEquip === 'verified' && g.civilianSalaryBlocked === 'verified',
      '未执勤无选择装备且无奖励时领取薪酬被拦截', '未执勤菜单拦截未验证'),
    step(g.criminalMenu === 'verified' && g.criminalTalkBlocked === 'verified' && g.criminalJoinBlocked === 'verified',
      '红名劫匪无法交谈或入职', '红名菜单拦截未验证'),
  ];
}
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

/** Tap a blocked desk row and assert no business panel opened. */
async function tapBlockedRow(runtime, desk, optionId) {
  const before = await runtime.readSceneDom();
  const panelsBefore = before.panelIds ?? [];
  await tapDeskRow(runtime, {menuId: desk.menu.id, deskId: desk.desk.id, optionId});
  const after = await runtime.readSceneDom();
  const option = desk.prepared.ui.hudMenu.options.find(item => item.id === optionId) ?? null;
  const verdict = evaluateBlockedDeskRow({option, panelsBefore, panelsAfter: after.panelIds ?? []});
  return {...verdict, panelsAfter: after.panelIds ?? [], blockedText: option?.blocked ?? null};
}

test('RN-044 非执勤与红名无法使用警局服务', async ({}, info) => {
  test.setTimeout(600_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '非执勤与红名无法使用警局服务', module: '07 警察执勤与执法',
    scope: 'police-desk-identity-permission', info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'civilianNoEquip'], ['A2', 'civilianSalaryBlocked'],
      ['A3', 'criminalTalkBlocked'], ['A4', 'criminalJoinBlocked'], ['A5', 'cleanup']],
    shotNames: SHOTS, displayBuilder,
  });
  const result = runtime.result;
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    await runtime.runStep('S1', 'city-on-foot-civilian', async () => {
      await runtime.dismissBlockingPanels();
      await runtime.setIdentityBaseline();
      const onFoot = await runOpenAreaTp({
        readStatus: () => runtime.readStatus(), readEntities: () => runtime.readEntities(),
        teleport: point => runtime.teleport(point), readUi: () => runtime.readUi(),
        readDom: () => runtime.readSceneDom(), expectedScene: 'roam',
        onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
      });
      if (!onFoot.ok) throw new Error(`${onFoot.status}: ${onFoot.reason}`);
      const status = await runtime.readStatus();
      if (status?.player?.identity !== 'civilian') {
        const ack = await runtime.setIdentity('civilian');
        const waited = await runtime.waitIdentity('civilian', {timeoutMs: 8000});
        if (ack?.ok !== true || !waited.ok) throw new Error('data-precondition: civilian-identity-not-confirmed');
      }
      runtime.setGate('entry', 'verified'); runtime.setGate('onFoot', 'verified');
      runtime.setStep('S1', {id: 'S1', name: 'city-on-foot-civilian', status: 'executed'});
      return {identity: 'civilian'};
    });

    await runtime.runStep('S2', 'civilian-desk-menu', async () => {
      const desk = await preparePoliceDesk(runtime);
      if (!desk.ok) throw new Error(`${desk.status}: ${desk.reason}`);
      const verdict = evaluateDeskMenu(desk.prepared.ui, {expect: {duty: 'start', equip: false}});
      if (!verdict.ok) throw new Error(`${verdict.status}: ${verdict.reasons[0]}`);
      result.civilianMenu = {menuId: desk.menu.id, options: verdict.options};
      runtime.setGate('civilianMenu', 'verified');
      runtime.setGate('civilianNoEquip', 'verified');
      await runtime.takeScreenshot(SHOTS[0], 'S2:civilian-menu', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S2', {id: 'S2', name: 'civilian-menu', status: 'executed'});
      return {deskId: desk.desk.id, menuId: desk.menu.id};
    });

    await runtime.runStep('S3', 'civilian-salary-blocked', async () => {
      const desk = await preparePoliceDesk(runtime);
      if (!desk.ok) throw new Error(`${desk.status}: ${desk.reason}`);
      const salary = desk.prepared.ui.hudMenu.options.find(option => option.id === 'salary') ?? null;
      if (!salary) throw new Error('oracle-invalid: salary-row-missing');
      const probe = await tapBlockedRow(runtime, desk, 'salary');
      result.civilianSalary = {blocked: Boolean(salary.blocked), blockedText: salary.blocked ?? null,
        panelsAfter: probe.panelsAfter, verdict: {ok: probe.ok, reason: probe.reason}};
      // If the account still has a pending chest, claim it through the product
      // salary box first, then re-read the blocked salary row. Do not mark the
      // gate verified while salary is still claimable.
      if (!salary.blocked) {
        const claimed = await claimPendingSalary(runtime);
        if (!claimed.ok) throw new Error(`${claimed.status}: ${claimed.reason}`);
        const cleared = await preparePoliceDesk(runtime);
        if (!cleared.ok) throw new Error(`${cleared.status}: ${cleared.reason}`);
        const salaryAfter = cleared.prepared.ui.hudMenu.options.find(option => option.id === 'salary') ?? null;
        if (!salaryAfter?.blocked) throw new Error('data-precondition: salary-still-claimable-after-clear');
        result.civilianSalary = {blocked: true, blockedText: salaryAfter.blocked, clearedPendingChest: true};
        const probeAfter = await tapBlockedRow(runtime, cleared, 'salary');
        if (!probeAfter.ok) throw new Error(`${probeAfter.status}: ${probeAfter.reason}`);
        runtime.setGate('civilianSalaryBlocked', 'verified');
        await runtime.takeScreenshot(SHOTS[1], 'S3:civilian-salary-blocked', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
        runtime.setStep('S3', {id: 'S3', name: 'civilian-salary-blocked', status: 'executed'});
        return result.civilianSalary;
      }
      if (!probe.ok) throw new Error(`${probe.status}: ${probe.reason}`);
      runtime.setGate('civilianSalaryBlocked', 'verified');
      await runtime.takeScreenshot(SHOTS[1], 'S3:civilian-salary-blocked', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S3', {id: 'S3', name: 'civilian-salary-blocked', status: 'executed'});
      return result.civilianSalary;
    });

    await runtime.runStep('S4', 'criminal-desk-menu', async () => {
      const ack = await runtime.setIdentity('criminal');
      const waited = await runtime.waitIdentity('criminal', {timeoutMs: 8000});
      if (ack?.ok !== true || !waited.ok) throw new Error('data-precondition: criminal-identity-not-confirmed');
      const desk = await preparePoliceDesk(runtime);
      if (!desk.ok) throw new Error(`${desk.status}: ${desk.reason}`);
      const speak = desk.prepared.ui.hudMenu.options.find(option => option.id === 'speak') ?? null;
      const duty = desk.prepared.ui.hudMenu.options.find(option => option.id === 'duty') ?? null;
      if (!speak) throw new Error('oracle-invalid: speak-row-missing');
      if (!duty) throw new Error('oracle-invalid: duty-row-missing');
      result.criminalMenu = {menuId: desk.menu.id, speakBlocked: Boolean(speak.blocked),
        dutyBlocked: Boolean(duty.blocked), speakText: speak.blocked ?? null, dutyText: duty.blocked ?? null};
      runtime.setGate('criminalMenu', 'verified');
      await runtime.takeScreenshot(SHOTS[2], 'S4:criminal-menu', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setStep('S4', {id: 'S4', name: 'criminal-menu', status: 'executed'});
      return result.criminalMenu;
    });

    await runtime.runStep('S5', 'criminal-talk-and-join-blocked', async () => {
      const desk = await preparePoliceDesk(runtime);
      if (!desk.ok) throw new Error(`${desk.status}: ${desk.reason}`);
      const talk = await tapBlockedRow(runtime, desk, 'speak');
      if (!talk.ok) throw new Error(`${talk.status}: ${talk.reason}`);
      runtime.setGate('criminalTalkBlocked', 'verified');
      const joinDesk = await preparePoliceDesk(runtime);
      if (!joinDesk.ok) throw new Error(`${joinDesk.status}: ${joinDesk.reason}`);
      const join = await tapBlockedRow(runtime, joinDesk, 'duty');
      if (!join.ok) throw new Error(`${join.status}: ${join.reason}`);
      runtime.setGate('criminalJoinBlocked', 'verified');
      result.criminalProbe = {talk: {blockedText: talk.blockedText, panelsAfter: talk.panelsAfter},
        join: {blockedText: join.blockedText, panelsAfter: join.panelsAfter}};
      runtime.setStep('S5', {id: 'S5', name: 'criminal-rows-blocked', status: 'executed'});
      return result.criminalProbe;
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    runtime.registerCleanupHook(async () => {
      const restored = await runtime.restoreIdentityBaseline().catch(() => ({ok: false}));
      return {ok: restored?.ok === true, reason: restored?.ok === true ? null : 'identity-restore-failed'};
    });
    await runtime.finalize();
  }
});
