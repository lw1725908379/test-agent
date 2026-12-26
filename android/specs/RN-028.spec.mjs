/*
 * RN-028 Android：空手直达走私车、原地切红名并核验待领额为 0，再在车旁经
 * GM 构造一件大件货物进手，真实移动端走私交易面板成交，核对货物离手与
 * 关联现金区待领款增加，最后真实长按领取并对账（随身现金增量 === 待领额减量）。
 * 产品链：city.sellCargo → settleSmugglerCargo → putCash → city_cash hold/settle。
 * 货物只能手持搬运（ch.cargo 单持，不入背包，city/index.ts:1483-1490），因此
 * 全程不抱货 TP：先空手 TP 到走私车并切红名（svc_smuggler_van/svc_cash_zone
 * 默认仅 criminal+police，交易禁警察，city/index.ts:1952-1965），再原地发货交易。
 * 地面拾货/搬运减速/放下已由 RN-024 独立覆盖，本用例不再重复长距离抱货找车。
 * GM `GIVE_CARGO` 只传 targetId（room.ts:7390-7392 拒绝 count）；QA 不返回
 * cargoId/现金账本，货物身份按交易面板报价状态、金额用 cash card 与货币栏对账。
 * 结果含中文业务 frontendDisplay（由 assert.json 合同与 displayBuilder 派生），不伪造通过。
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {runOpenAreaTp} from '../flows/open-area-tp.mjs';
import {readProductItems, selectProductCargo} from '../flows/product-items.mjs';
import {holdInteractUntil} from '../flows/city-cash-actions.mjs';
import {selectLiveInteractables} from '../flows/live-interact-stage.mjs';
import {evaluateIdentity, evaluateHudIdentity, findControl, isActionIdle} from '../flows/hud-semantics.mjs';
import {
  findClaimableCashZone, parseMoney, readCurrencyAmount,
} from '../flows/city-fence-cash.mjs';
import {commitSmugglerSale, evaluateSmugglerCashClaim, isCarryingCargo, openSmugglerTrade} from '../flows/city-smuggler-put.mjs';
import {cargoDoorPoint, rankInteractCandidates} from '../flows/target-prefilter.mjs';
import {walkToTarget} from '../flows/city-walk.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-028.assert.json'), 'utf8'));
const CASE_ID = 'RN-028';
const SHOTS = ['01-city-ready.png', '02-cargo-carried.png', '03-payout-pending.png', '04-cash-zone-ready.png', '05-cash-claimed.png'];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', identity: 'verified', cargoHeld: 'verified', smuggler: 'verified',
  sold: 'verified', handCleared: 'verified', payout: 'verified', cashZone: 'verified',
  claimed: 'verified', cleanup: 'verified', screenshots: 'verified',
});

function describeDisplay(result) {
  const g = result.gates || {};
  const bad = String(result.reason || '').slice(0, 100);
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status: ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed', message: `${fail}${bad ? `（${bad}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.identity === 'verified', '已进入迈阿密并按 QA 确认为红名', '城内红名前置未验证'),
    step(g.cargoHeld === 'verified', '已确认大件货物处于搬运状态', '手持大件货物未验证'),
    step(g.smuggler === 'verified' && g.sold === 'verified' && g.handCleared === 'verified' && g.payout === 'verified',
      '走私车交易已成交、货物已离手且货款已进入关联现金区', '走私交易、货物离手或货款入账未验证'),
    step(g.cashZone === 'verified' && g.claimed === 'verified', '现金区长按领取后随身现金与走私车待领额对账已核对', '现金区领取或钱包增量未验证'),
  ];
}
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Real mask-up hold with QA + HUD parity; reports mask-unavailable in safe zones. */
async function tryMaskUp(runtime) {
  let status = await runtime.readStatus();
  if (status?.player?.identity === 'criminal') return {ok: true, status};
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const dom = await runtime.readSceneDom();
    const fire = findControl(dom, 'fire');
    if (!fire) return {ok: false, reason: 'oracle-invalid: fire-control-unexposed'};
    if (fire.mode !== 'mask') return {ok: false, reason: 'mask-unavailable'};
    await runtime.holdControl('fire', 650);
    const deadline = Date.now() + 7000;
    do {
      status = await runtime.readStatus();
      const ui = await runtime.readUi().catch(() => null);
      const hudDom = await runtime.readSceneDom().catch(() => null);
      if (status?.player?.identity === 'criminal' && isActionIdle(ui) === true
          && evaluateHudIdentity(hudDom, 'criminal').ok === true) return {ok: true, status};
      await sleep(180);
    } while (Date.now() < deadline);
  }
  return {ok: false, reason: 'mask-up-not-confirmed', status};
}

/**
 * Position empty-handed at a smuggler stand WITHOUT requiring a HUD menu.
 * Civilian players see no smuggler menu (faction-gated), so the menu-bound
 * prepare helper cannot position us before mask-up. Miami foot service also
 * requires the rear cargo-door zone (`miamiCashout atCargoDoor`), so computed
 * cargo-door points are preferred over generic QA stands on the van flank.
 */
async function positionAtTarget(runtime, target, teleportOnce) {
  const doorPoint = cargoDoorPoint(target);
  let point = null;
  let face = null;
  let standEvidence = null;
  if (doorPoint) {
    point = {x: doorPoint.x, y: doorPoint.y, z: doorPoint.z};
    face = {x: target.x, z: target.z};
    standEvidence = {point, source: 'cargo-door'};
  } else {
    let stand = null;
    try { stand = await runtime.readStand(target.id); } catch { stand = null; }
    if (stand?.ok !== true || stand.found !== true || stand.target?.id !== target.id || !stand.stand)
      return {ok: false, reason: 'stand-target-not-found'};
    point = {x: stand.stand.x, y: stand.stand.y, z: stand.stand.z};
    if (![point.x, point.y, point.z].every(Number.isFinite)) return {ok: false, reason: 'stand-point-unexposed'};
    const near = stand.target.nearestPoint;
    face = near && Number.isFinite(near.x) && Number.isFinite(near.z)
      ? {x: near.x, z: near.z} : {x: target.x, z: target.z};
    standEvidence = stand.stand;
  }
  const tp = await teleportOnce(point);
  if (tp?.ok !== true) return {ok: false, reason: 'stand-teleport-not-acknowledged'};
  const landed = await runtime.waitFor(async () => {
    const s = await runtime.readStatus().catch(() => null);
    const p = s?.player;
    const ok = s?.ok === true && s.scene?.locId === 'roam' && p?.grounded === true
      && p?.swimming === false && p?.inVehicle === false && Number.isFinite(p?.speed) && p.speed <= 0.22
      && Math.hypot(p.x - point.x, p.y - point.y, p.z - point.z) <= 0.7;
    return {ok, status: s};
  }, {timeoutMs: 6000, pollMs: 150, label: 'target-stand-landing'});
  if (!landed.ok) return {ok: false, reason: 'stand-landing-unverified'};
  const facing = await runtime.alignFacing({
    targetId: target.id, target: {id: target.id, x: face.x, z: face.z},
    facePoint: {x: face.x, z: face.z}, expectedScene: 'roam',
  }).catch(error => ({ok: false, reason: String(error?.message ?? error).slice(0, 100)}));
  if (facing?.ok !== true) return {ok: false, reason: facing?.reason ?? 'target-facing-unverified'};
  return {ok: true, stand: standEvidence};
}

/**
 * Reach a claimable cash zone by obstacle-avoiding walk (`/__qa/path` +
 * local pedestrian capsule sweep / VFH via `city-walk.mjs`) and verify the
 * live hold menu; falls back to teleport-based `findClaimableCashZone` only
 * when walking or menu verification fails.
 */
async function prepareCashZoneWalkFirst(runtime, {near = null, targetId = null} = {}) {
  const tried = [];
  const entities = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=64&kind=city_cash')
    .catch(() => null);
  if (entities?.ok === true) {
    const candidates = selectLiveInteractables(entities, {kinds: ['city_cash'], max: 10})
      .filter(target => !targetId || target.id === targetId)
      .sort((a, b) => (near && Number.isFinite(near.x)
        ? Math.hypot(a.x - near.x, a.z - near.z) - Math.hypot(b.x - near.x, b.z - near.z) : 0));
    for (const target of candidates.slice(0, 3)) {
      const standRes = await runtime.readStand(target.id).catch(() => null);
      const point = standRes?.stand && [standRes.stand.x, standRes.stand.z].every(Number.isFinite)
        ? {x: standRes.stand.x, y: Number.isFinite(standRes.stand.y) ? standRes.stand.y : null, z: standRes.stand.z} : null;
      if (!point) { tried.push({id: target.id, stage: 'walk', reason: 'cash-stand-unexposed'}); continue; }
      const walked = await walkToTarget(runtime, point, {ignoreObstacleIds: [target.id]})
        .catch(error => ({ok: false, reason: String(error?.message ?? error).slice(0, 100)}));
      if (!walked.ok) { tried.push({id: target.id, stage: 'walk', reason: walked.reason, walk: walked}); continue; }
      const facing = await runtime.alignFacing({
        targetId: target.id, target: {id: target.id, x: target.x, z: target.z},
        facePoint: {x: target.x, z: target.z}, expectedScene: 'roam',
      }).catch(error => ({ok: false, reason: String(error?.message ?? error).slice(0, 100)}));
      if (facing?.ok !== true) { tried.push({id: target.id, stage: 'face', reason: facing?.reason ?? 'face-unverified'}); continue; }
      const menuWait = await runtime.waitFor(async () => {
        const ui = await runtime.readUi().catch(() => null);
        const menu = ui?.hudMenu;
        const option = menu?.id === `inter:${target.id}`
          ? menu.options?.find(item => item?.hold === true && !item.blocked) : null;
        return {ok: Boolean(option), ui, option};
      }, {timeoutMs: 4000, pollMs: 150, label: 'cash-zone-walk-menu'});
      if (!menuWait.ok) { tried.push({id: target.id, stage: 'menu', reason: 'cash-menu-unavailable-after-walk'}); continue; }
      return {ok: true, target, option: menuWait.status.option, prepared: {ui: menuWait.status.ui}, method: 'walk', walk: walked, tried};
    }
  }
  const fallback = await findClaimableCashZone(runtime, {near, targetId});
  return {...fallback, method: fallback.ok ? 'tp-fallback' : null, tried: [...tried, ...(fallback.tried ?? [])]};
}

/**
 * Close the smuggler trade panel. The product registers it as a bare overlay
 * panel with no close button (`panels.ts` bare layouts), so the mobile close
 * channel is the bridge `close_panel` command, exposed through the runtime's
 * audited safe-dismiss path (`SCENE_OVERLAY_SAFE_DISMISS_PANELS`).
 */
async function closeSmugglerPanel(runtime) {
  const before = await runtime.readUi().catch(() => null);
  if (before?.topPanel !== 'smuggler' && before?.panelsOpen !== true) return {ok: true, already: true};
  const dismissed = await runtime.dismissBlockingPanels().catch(() => null);
  const after = await runtime.readUi().catch(() => null);
  const dom = await runtime.readSceneDom().catch(() => null);
  const stillOpen = after?.topPanel === 'smuggler' || dom?.panelIds?.includes('smuggler') === true;
  return stillOpen
    ? {ok: false, reason: 'data-precondition: smuggler-panel-close-unverified', dismissed}
    : {ok: true, dismissed: dismissed?.dismissed ?? null};
}

/**
 * Read the HUD currency-bar cash amount with retries. The bar is projected
 * only while visible, so reads taken with the interact menu/panel up (or
 * right after a teleport) can come back unparsed; retry, then step to an
 * open area and retry once more before declaring the oracle unavailable.
 */
async function readWalletCash(runtime, {rounds = 6, pollMs = 600, tpFallback = false} = {}) {
  let last = null;
  const roundCount = tpFallback ? 2 : 1;
  for (let round = 0; round < roundCount; round += 1) {
    for (let i = 0; i < rounds; i += 1) {
      const wallet = readCurrencyAmount(await runtime.readSceneDom().catch(() => null), 'cash');
      if (wallet.ok) return wallet;
      last = wallet;
      await sleep(pollMs);
    }
    if (round === 0) {
      await runOpenAreaTp({
        readStatus: () => runtime.readStatus(), readEntities: () => runtime.readEntities(),
        teleport: point => runtime.teleport(point), readUi: () => runtime.readUi(),
        readDom: () => runtime.readSceneDom(), expectedScene: 'roam',
        onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
      }).catch(() => null);
    }
  }
  return last ?? {ok: false, reason: 'currency-bar-unexposed', amount: null, kind: 'cash'};
}

test('RN-028 走私大件货物成交并在现金区领取货款', async ({}, info) => {
  test.setTimeout(600_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '走私大件货物成交并领取货款', module: '05 搜刮、劫案与销赃取现',
    scope: 'city-smuggler-cargo-sale-cash-claim', info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'sold'], ['A2', 'payout'], ['A3', 'cashZone'], ['A4', 'claimed']],
    shotNames: SHOTS, displayBuilder,
  });
  const result = runtime.result;
  const gm = {cargo: null, granted: false, sold: false};
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    // S1: empty-handed TP straight to a smuggler, mask up in place (safe-zone fallback:
    // open-area mask then empty-handed TP back), verify its cash zone is empty.
    await runtime.runStep('S1', 'city-redname-ready', async () => {
      await runtime.dismissHintCards();
      await runtime.dismissBlockingPanels().catch(() => {});
      if (isCarryingCargo(await runtime.readSceneDom().catch(() => null)))
        throw new Error('data-precondition: preexisting-hand-cargo-cannot-be-attributed-to-this-run');
      // Deterministic civilian baseline so finalize() restores tourist state last.
      const initialStatus = await runtime.readStatus().catch(() => null);
      if (initialStatus?.player?.identity && initialStatus.player.identity !== 'civilian') {
        await runtime.setIdentity('civilian');
        await runtime.waitIdentity('civilian', {timeoutMs: 8000}).catch(() => {});
      }
      await runtime.setIdentityBaseline();
      await runtime.heal().catch(() => {});
      const teleportOnce = async point => {
        const first = await runtime.teleport(point);
        if (first?.ok === true) return first;
        await sleep(450);
        return runtime.teleport(point);
      };
      let entities = null;
      for (let attempt = 0; attempt < 4 && entities?.ok !== true; attempt += 1) {
        try {
          entities = await runtime.readEntities('?includeInteractables=true&includeContainers=false&includeNpcs=false&includeVehicles=false&includeHidden=true&limit=256&kind=city_smuggler');
        } catch (error) {
          if (!/fetch failed|other side closed/i.test(String(error?.message ?? error))) throw error;
          try { await runtime.reopenQa(); } catch { /* retry QA */ }
          await sleep(500);
        }
      }
      if (entities?.ok !== true) throw new Error('oracle-invalid: smuggler-entities-unavailable');
      const live = selectLiveInteractables(entities, {kinds: ['city_smuggler'], max: 32});
      const candidates = rankInteractCandidates(live, {excludeLocked: true, max: 4});
      const attempts = [];
      let buyer = null;
      for (const target of candidates) {
        const prepared = await positionAtTarget(runtime, target, teleportOnce);
        if (!prepared.ok) { attempts.push({targetId: target.id, stage: 'position', reason: prepared.reason}); continue; }
        runtime.setGate('onFoot', 'verified');
        let masked = await tryMaskUp(runtime);
        if (!masked.ok && masked.reason === 'mask-unavailable') {
          // Safe zone at the van: mask at an open area, then TP back empty-handed.
          const open = await runOpenAreaTp({
            readStatus: () => runtime.readStatus(), readEntities: () => runtime.readEntities(),
            teleport: point => teleportOnce(point), readUi: () => runtime.readUi(),
            readDom: () => runtime.readSceneDom(), expectedScene: 'roam',
            onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
          });
          if (!open.ok) { attempts.push({targetId: target.id, stage: 'mask-fallback-tp', reason: `${open.status}: ${open.reason}`}); continue; }
          masked = await tryMaskUp(runtime);
          if (!masked.ok) { attempts.push({targetId: target.id, stage: 'mask-fallback', reason: masked.reason}); continue; }
          const repositioned = await positionAtTarget(runtime, target, teleportOnce);
          if (!repositioned.ok) { attempts.push({targetId: target.id, stage: 'reposition', reason: repositioned.reason}); continue; }
        }
        if (!masked.ok) { attempts.push({targetId: target.id, stage: 'mask', reason: masked.reason}); continue; }
        const status = await runtime.readStatus();
        const identity = evaluateIdentity(status, 'criminal', {sceneId: 'roam'});
        if (!identity.ok) { attempts.push({targetId: target.id, stage: 'identity', reason: identity.reasons?.[0] ?? 'unverified'}); continue; }
        const hudIdentity = evaluateHudIdentity(await runtime.readSceneDom(), 'criminal');
        if (!hudIdentity.ok) { attempts.push({targetId: target.id, stage: 'hud', reason: hudIdentity.reasons?.[0] ?? 'unverified'}); continue; }
        const opened = await openSmugglerTrade(runtime, {targetId: target.id, requireHandCargo: false});
        if (!opened.ok) {
          const uiNow = await runtime.readUi().catch(() => null);
          attempts.push({targetId: target.id, stage: 'panel', reason: opened.reason,
            tried: opened.tried ?? null, hudMenu: uiNow?.hudMenu ?? null});
          continue;
        }
        const amount = opened.view.cashZone?.visible ? parseMoney(opened.view.cashZone.amount) : 0;
        if (!Number.isSafeInteger(amount)) {
          await closeSmugglerPanel(runtime).catch(() => {});
          attempts.push({targetId: target.id, stage: 'payout', reason: 'smuggler-payout-unparsed'});
          throw new Error('oracle-invalid: smuggler-payout-unparsed');
        }
        // Baseline-aware: a previous interrupted run may leave pending cash on
        // this van (product exposes no GM to clear payout). Any readable
        // amount is recorded as the baseline; S3 verifies the sale increment
        // and S4 verifies wallet-delta == payout-decrease from post-sale.
        attempts.push({targetId: target.id, stage: 'payout-baseline', amount});
        const close = await closeSmugglerPanel(runtime);
        if (!close.ok) throw new Error(close.reason || 'data-precondition: smuggler-panel-close-unverified');
        buyer = {target: opened.target ?? target, payoutBefore: amount};
        break;
      }
      result.smugglerProbe = {candidateCount: live.length, attempts};
      if (!buyer) throw new Error('data-precondition: no-readable-smuggler-cash-zone');
      result.smuggler = {id: buyer.target.id, cashBefore: buyer.payoutBefore ?? 0,
        x: buyer.target.x ?? null, y: buyer.target.y ?? null, z: buyer.target.z ?? null,
        yaw: buyer.target.yaw ?? null,
        point: {x: buyer.target.x ?? null, z: buyer.target.z ?? null}};
      runtime.setGate('entry', 'verified'); runtime.setGate('onFoot', 'verified');
      runtime.setGate('identity', 'verified'); runtime.setGate('smuggler', 'verified');
      runtime.setStep('S1', {id: 'S1', name: 'city-redname-ready', status: 'executed', smugglerId: buyer.target.id});
      await runtime.takeScreenshot(SHOTS[0], '红名城内场景就绪', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {identity: 'criminal', smugglerId: buyer.target.id};
    });

    // S2: at the locked smuggler, GM-construct one cargo crate directly into hand.
    // Ground pickup / carry slowdown / drop are covered by RN-024; this case owns
    // the sale + cash-zone claim chain, so no carried-cargo TP is performed.
    await runtime.runStep('S2', 'obtain-hand-cargo', async () => {
      const domBefore = await runtime.readSceneDom();
      if (isCarryingCargo(domBefore)) throw new Error('data-precondition: preexisting-hand-cargo-cannot-be-attributed-to-this-run');
      const catalog = await readProductItems();
      if (!catalog.ok) throw new Error(`oracle-invalid: ${catalog.reason}`);
      const cargo = selectProductCargo(catalog.cargo);
      if (!cargo) throw new Error('oracle-invalid: product-cargo-dictionary-empty');
      // room.ts:7390-7392 give_cargo rejects count; pass targetId only (RN-019/RN-024).
      const grant = await runtime.economyGm('GM_COMMAND_KIND_GIVE_CARGO', {targetId: cargo.id});
      if (grant?.ok !== true) throw new Error('data-precondition: give-cargo-rejected');
      gm.cargo = cargo; gm.granted = true;
      const wait = await runtime.waitFor(async () => {
        const dom = await runtime.readSceneDom();
        return {ok: isCarryingCargo(dom), dom};
      }, {timeoutMs: 10_000, pollMs: 200, label: 'gm-cargo-hand-ready'});
      if (!wait.ok) throw new Error('oracle-invalid: gm-cargo-hand-unverified');
      result.cargo = {source: 'gm-give-cargo-at-smuggler', cargoId: cargo.id, handMode: 'drop',
        smugglerId: result.smuggler?.id ?? null};
      runtime.setGate('cargoHeld', 'verified');
      runtime.setStep('S2', {id: 'S2', name: 'cargo-held', status: 'executed', source: 'gm-give-cargo-at-smuggler', cargoId: cargo.id});
      await runtime.takeScreenshot(SHOTS[1], '大件货物已处于搬运状态', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {source: 'gm-give-cargo-at-smuggler', cargoId: cargo.id, held: true};
    });

    await runtime.runStep('S3', 'smuggler-sale-and-payout', async () => {
      const sale = await commitSmugglerSale(runtime, {targetId: result.smuggler.id, expectedHandCargo: true});
      if (!sale.ok) throw new Error(sale.reason);
      gm.sold = true;
      result.sale = {smugglerId: sale.target.id, handBefore: sale.handBefore, heldAfter: false,
        smugglerPoint: {x: sale.target.x, z: sale.target.z},
        cashBefore: sale.payoutBefore, cashAfter: sale.payoutAfter, cashDelta: sale.payoutDelta};
      runtime.setGate('smuggler', 'verified'); runtime.setGate('sold', 'verified');
      runtime.setGate('handCleared', 'verified'); runtime.setGate('payout', 'verified');
      runtime.setStep('S3', {id: 'S3', name: 'smuggler-sale-settled', status: 'executed',
        heldAfter: false, payoutIncrease: sale.payoutDelta});
      await runtime.takeScreenshot(SHOTS[2], '走私成交后货款已进入现金区', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      // commitSmugglerSale leaves the panel reopened; the wallet strip only
      // exists inside business panels (roam HUD has no currency-bar), so read
      // the pre-claim wallet here while the panel is still open.
      const walletBeforeClaim = await readWalletCash(runtime).catch(() => null);
      result.walletBeforeClaim = walletBeforeClaim?.ok ? walletBeforeClaim.amount : null;
      const close = await closeSmugglerPanel(runtime);
      if (!close.ok) throw new Error(close.reason || 'data-precondition: smuggler-panel-close-unverified');
      const cash = await prepareCashZoneWalkFirst(runtime, {near: sale.target});
      if (!cash.ok) throw new Error(`oracle-invalid: ${cash.reason}`);
      runtime.setGate('cashZone', 'verified');
      result.cashZone = {id: cash.target.id, optionId: cash.option.id, hold: cash.option.hold === true,
        method: cash.method ?? null, walk: cash.walk ?? null,
        distanceFromSmuggler: Number.isFinite(cash.target.x) ? Math.hypot(cash.target.x - sale.target.x, cash.target.z - sale.target.z) : null};
      return {smugglerId: sale.target.id, cashZoneId: cash.target.id, payoutIncrease: sale.payoutDelta};
    });

    await runtime.runStep('S4', 'cash-zone-hold-claim', async () => {
      // Wallet was read in S3 with the smuggler panel open (its strip is the
      // only currency-bar mount); the roam HUD exposes no wallet amount.
      const walletBefore = result.walletBeforeClaim;
      if (!Number.isSafeInteger(walletBefore))
        throw new Error('oracle-invalid: wallet-cash-unexposed-before-claim');
      const cash = await prepareCashZoneWalkFirst(runtime, {near: result.sale?.smugglerPoint ?? null,
        targetId: result.cashZone?.id ?? null});
      if (!cash.ok) throw new Error(`oracle-invalid: ${cash.reason}`);
      result.cashZone.walletBefore = walletBefore;
      if (!result.cashZone.method) result.cashZone.method = cash.method ?? null;
      await runtime.takeScreenshot(SHOTS[3], '现金区出现可领取选项', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      // Settlement oracle is the post-claim panel reconciliation below; the
      // hold probe only bounds the press: release after the first collect
      // cycle completes (active -> idle) or after a bounded 3s hold.
      let sawActive = false;
      const held = await holdInteractUntil(runtime, {
        optionId: cash.option.id, menuId: cash.prepared.ui.hudMenu.id, targetId: cash.target.id,
        timeoutMs: 5000, pollMs: 70,
        probe: async ({ui, elapsedMs}) => {
          const active = ui?.action?.active === true;
          if (active) sawActive = true;
          return {done: (sawActive && !active) || elapsedMs >= 3000, active, elapsedMs};
        },
      });
      if (!held.ok && held.activeObserved !== true) throw new Error(`biz-fail: ${held.reason}`);
      const afterUi = await runtime.waitFor(async () => {
        const ui = await runtime.readUi();
        return {ok: isActionIdle(ui) === true, ui};
      }, {timeoutMs: 5000, pollMs: 120, label: 'cash-claim-idle'});
      if (!afterUi.ok) throw new Error('biz-fail: cash-claim-action-not-idle');
      const holdAfter = (afterUi.status.ui?.hudMenu?.id === `inter:${cash.target.id}`)
        ? afterUi.status.ui.hudMenu.options?.some(option => option?.hold === true && !option.blocked) : false;
      // Walk back to the van's rear cargo door (no teleport), then reopen the
      // panel in place: the wallet strip exists only inside the panel, so the
      // post-claim wallet and payout are read together from that one view.
      const doorPoint = cargoDoorPoint(result.smuggler ?? {});
      const walkedBack = doorPoint
        ? await walkToTarget(runtime, doorPoint).catch(error => ({ok: false, reason: String(error?.message ?? error).slice(0, 100)}))
        : {ok: false, reason: 'cargo-door-point-unavailable'};
      const buyerView = await openSmugglerTrade(runtime, {targetId: result.sale.smugglerId, requireHandCargo: false});
      if (!buyerView.ok) throw new Error(`oracle-invalid: post-claim-smuggler-view-${buyerView.reason}`);
      const walletAfter = await readWalletCash(runtime).catch(() => null);
      if (!walletAfter?.ok) throw new Error(`oracle-invalid: ${walletAfter?.reason ?? 'currency-bar-unexposed'}`);
      const payoutAfter = parseMoney(buyerView.view.cashZone?.amount ?? '') ?? 0;
      const payoutDecrease = result.sale.cashAfter - payoutAfter;
      const close = await closeSmugglerPanel(runtime);
      if (!close.ok) throw new Error(close.reason || 'data-precondition: smuggler-panel-close-unverified');
      result.walkBackToVan = walkedBack;
      const verdict = evaluateSmugglerCashClaim({
        beforeCash: walletBefore, afterCash: walletAfter.amount,
        actionIdle: true, holdAvailable: holdAfter,
      });
      if (!verdict.ok) throw new Error(`${verdict.status}: ${verdict.reason}`);
      if (payoutDecrease !== verdict.delta)
        throw new Error('biz-fail: wallet-delta-does-not-match-same-smuggler-payout-decrease');
      runtime.setGate('claimed', 'verified');
      result.claim = {delta: verdict.delta, walletAfter: walletAfter.amount, holdStillAvailable: holdAfter,
        sameBuyerPayoutAfter: payoutAfter, associatedPayoutDecrease: payoutDecrease,
        activeObserved: held.activeObserved, holdElapsedMs: held.elapsedMs};
      runtime.setStep('S4', {id: 'S4', name: 'cash-claimed', status: 'executed', delta: verdict.delta});
      await runtime.takeScreenshot(SHOTS[4], '领取后随身现金已增加', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {delta: verdict.delta, holdStillAvailable: holdAfter};
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    runtime.registerCleanupHook(async () => {
      const dom = await runtime.readSceneDom().catch(() => null);
      if (!isCarryingCargo(dom)) return {ok: true, skipped: true, reason: 'cargo-not-held-at-cleanup'};
      const dropped = await runtime.tapControl('fire');
      const after = await runtime.readSceneDom().catch(() => null);
      const released = !isCarryingCargo(after);
      result.cargoCleanup = {inputDelivered: dropped?.delivered === true, noLongerHeld: released,
        source: result.cargo?.source ?? null};
      return {ok: dropped?.delivered === true && released, reason: released ? null : 'cargo-cleanup-release-unverified'};
    });
    await runtime.finalize();
  }
});
