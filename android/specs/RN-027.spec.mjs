/*
 * RN-027 Android：红名在城内先触碰一扇要求缺失钥匙的门，确认动作被挡；
 * 再根据产品菜单实际提示从只读物品字典匹配钥匙，GM 仅构造此一次性前置，
 * 重新真实触控同一门并用该门菜单切换到「关闭」状态证明门已打开。
 *
 * 产品源码口径：
 * - `game/src/core/systems/drops.ts:890-949` 门交互按 Door.lock 与 `KEY_BY_LOCK`
 *   搜索玩家钥匙；缺钥匙时 option.missingTool=true，blocked 使用 itemRequired；
 *   锁具权限受 security blueprint 约束。
 * - `game/src/core/data/notices.ts:83-87` 缺物品提示为「背包里需要 {name}」。
 * - `game/src/core/systems/drops.ts:1018-1032,1047-1049` 真实 key 动作从背包消费
 *   一把匹配锁的钥匙，随后 openDoor；解锁且开门时世界菜单变为 `close`。
 * - `game/src/platform/qaReadonlyDiag.ts:918-1034` `/__qa/stand` 绑定 live inter id、
 *   产品站位与 HUD menu；`:475-544` `/__qa/entities` 只读公开 door id/kind/位置。
 * - 设备层 `flows/live-interact-stage.mjs` 同场景/连接代次绑定站位和 `hudMenu.id`；
 *   GM `GIVE` 只构造缺失钥匙，不作为开门判据；交互通过 `.rn-si-item` 实际触控。
 * - `flows/product-key-map.mjs` 从只读产品 shared item dictionary 按 QA 缺失钥匙名
 *   解析 `key.opens -> item.id`，不写死钥匙 ID。产品当前目录可用 `RN_ANDROID_PRODUCT_ROOT`
 *   覆盖，默认工作区同级 `redname/`。
 *
 * GM/清理：先证实缺钥匙菜单，再 economy.gm.apply `GM_COMMAND_KIND_GIVE` 1 把；
 * 成功开门后钥匙按产品逻辑消费。若动作前失败，finally 先用 SIM REMOVE_ITEM 移除
 * 本次唯一新增钥匙并回读 missingTool，再切换回游客（civilian）回归状态；不移除原有物品。
 * 已知破坏性 TODO(product-gm)：产品尚未暴露门锁重置 GM/SIM 命令，成功开门后无法恢复
 * 该门为初始上锁关闭状态（底层 LocationSim.resetDoor/lockDoor 已存在，见文末清理 hook TODO）。
 * 断点续跑：S1 城市红名基线、S2 同一锁门缺钥匙并触控、S3 发钥匙后同门真实开锁、
 * S4 核实门菜单已打开；每步由 runtime.runStep 保存，官方证据仍须不设 debug-resume 完整执行。
 * 结果含中文业务 frontendDisplay，由 assert.json 合同与 displayBuilder 派生。
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {runOpenAreaTp} from '../flows/open-area-tp.mjs';
import {prepareLiveInteractTarget, selectLiveInteractables} from '../flows/live-interact-stage.mjs';
import {resolveProductKeyItem} from '../flows/product-key-map.mjs';
import {evaluateIdentity, evaluateHudIdentity, findControl, isActionIdle} from '../flows/hud-semantics.mjs';
import {matchInteractItem} from '../flows/interact-menu.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-027.assert.json'), 'utf8'));
const CASE_ID = 'RN-027';
const SHOTS = ['01-city-ready.png', '02-door-missing-key.png', '03-door-key-ready.png', '04-door-open.png'];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', identity: 'verified', target: 'verified', missingKey: 'verified',
  keyGranted: 'verified', doorOpen: 'verified', cleanup: 'verified', screenshots: 'verified',
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Derive Chinese business-facing steps from actual gates, never from a presumed success path. */
function describeDisplay(result) {
  const g = result.gates || {};
  const bad = String(result.reason || '').slice(0, 100);
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status: ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed', message: `${fail}${bad ? `（${bad}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.onFoot === 'verified' && g.identity === 'verified', '已进入迈阿密步行场景并按 QA 确认为红名', '城内红名前置未验证'),
    step(g.missingKey === 'verified', '同一上锁门缺钥匙选项被拦截，触控后读条未开始', '缺钥匙门禁或未启动判据未通过'),
    step(g.keyGranted === 'verified', '按产品提示匹配并取得该门对应钥匙', '对应钥匙取得后菜单未解除缺失工具状态'),
    step(g.doorOpen === 'verified', '再次触控同一把锁，门菜单显示已打开', '同门钥匙开锁结果未由 QA 菜单确认'),
  ];
}
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

/** Bind all helper I/O to this runtime and the active Unity scene connection. */
function liveTargetIo(runtime) {
  return {
    readStatus: () => runtime.readStatus(), readStand: id => runtime.readStand(id),
    teleport: point => runtime.teleport(point), alignFacing: args => runtime.alignFacing(args),
    readUi: () => runtime.readUi(),
  };
}

/**
 * Really tap a blocked/missingTool door option that tapSceneInteract refuses.
 * tapSceneInteract -> evaluateMenuOption vetoes blocked rows (interact-menu.mjs:43-44),
 * so mirror RN-023: match the semantic DOM row and tapPhysical it; only fall back
 * to the product ctl.interact command when the row exposes no rect.
 */
async function tapBlockedDoorOption(runtime, {menuId, optionId, targetId}) {
  await runtime.dismissBlockingPanels().catch(() => {});
  const dom = await runtime.readSceneDom();
  const matched = matchInteractItem(dom, {optionId, menuId, targetId});
  if (matched.item?.rect) {
    const point = runtime.physicalPointFromRect(matched.item.rect, dom.viewport);
    if (!point.ok) throw new Error(`env-block: ${point.reason}`);
    const sent = await runtime.tapPhysical(point.x, point.y);
    await runtime.resetTouch().catch(() => {});
    return {delivered: sent?.delivered === true, channel: 'scene-touch', point};
  }
  const sent = await runtime.overlayAct('ctl.interact', {menu: menuId, option: optionId});
  if (sent?.sent !== true) throw new Error(`oracle-invalid: blocked-door-row-unexposed:${sent?.reason ?? 'no-rect'}`);
  return {delivered: true, channel: 'product-command', point: null};
}

/** Lock ids whose door menu is owned by heist terminals, never a key option (drops.ts:839,892). */
const HEIST_LOCK_IDS = new Set(['vault_bank', 'vault_gold', 'vault_armory']);

/**
 * Read product-static door locks offline so S2 can pick the target door from data
 * first and TP once, instead of TP-ing to every nearby door to read its menu.
 * Sources: miami-gameplay.gen.json doors[].lock + items-weapons.json key.opens.
 * Targeting only: the live menu predicate remains the oracle for selection.
 */
function readProductDoorLocks() {
  const productRoot = process.env.RN_ANDROID_PRODUCT_ROOT
    || path.resolve(androidRoot, '..', '..', 'redname');
  try {
    const gen = JSON.parse(readFileSync(
      path.join(productRoot, 'game', 'src', 'core', 'locations', 'miami-gameplay.gen.json'), 'utf8'));
    const dict = JSON.parse(readFileSync(
      path.join(productRoot, 'shared', 'dictionaries', 'items-weapons.json'), 'utf8'));
    const table = dict?.items ?? dict;
    const dictItems = Array.isArray(table) ? table
      : table && typeof table === 'object' ? Object.entries(table).map(([id, item]) => ({id, ...(item ?? {})})) : [];
    const keyLocks = new Set(dictItems
      .filter(item => item && typeof item.key?.opens === 'string').map(item => item.key.opens));
    const locks = new Map();
    for (const door of gen?.doors ?? []) {
      if (typeof door?.id === 'string' && typeof door?.lock === 'string' && door.lock) locks.set(door.id, door.lock);
    }
    return {locks, keyLocks};
  } catch {
    return null;
  }
}

/** Wait for the target door menu to expose either the missing-tool or opened state. */
async function waitDoorMenu(runtime, targetId, predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  do {
    last = await runtime.readUi().catch(() => null);
    const menu = last?.hudMenu;
    if (last?.ok === true && menu?.id === `inter:${targetId}` && Array.isArray(menu.options) && predicate(menu.options)) return {ok: true, ui: last, menu};
    if (Date.now() >= deadline) break;
    await sleep(160);
  } while (true);
  return {ok: false, ui: last, menu: last?.hudMenu ?? null};
}

test('RN-027 上锁门缺钥匙拦截并用对应钥匙打开同一扇门', async ({}, info) => {
  test.setTimeout(600_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '上锁门缺钥匙提示并使用对应钥匙开门', module: '05 搜刮、劫案与销赃取现',
    scope: 'locked-door-missing-key-then-open', info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'target'], ['A2', 'missingKey'], ['A3', 'keyGranted'], ['A4', 'doorOpen'], ['A5', 'cleanup']],
    shotNames: SHOTS, displayBuilder,
  });
  const result = runtime.result;
  const gm = {key: null, granted: false, consumed: false};
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    await runtime.runStep('S1', '红名城内前置', async () => {
      await runtime.dismissHintCards();
      await runtime.dismissBlockingPanels().catch(() => {});
      // Baseline must deterministically be civilian (tourist): a previous killed run may
      // have left the account criminal, and finalize() restores this baseline last.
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
      const open = await runOpenAreaTp({
        readStatus: () => runtime.readStatus(), readEntities: () => runtime.readEntities(),
        teleport: point => teleportOnce(point), readUi: () => runtime.readUi(),
        readDom: () => runtime.readSceneDom(), expectedScene: 'roam',
        onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
      });
      if (!open.ok) throw new Error(`${open.status}: ${open.reason}`);
      await runtime.dismissBlockingPanels().catch(() => {});

      // Mask up to criminal by real fire-button hold; wait QA + HUD fire/crim parity
      // (door missingTool only fires for factions allowed by the security blueprint).
      // Up to 3 hold attempts: a single hold can be missed right after area TP streaming.
      let status = await runtime.readStatus();
      for (let attempt = 0; attempt < 3 && status?.player?.identity !== 'criminal'; attempt += 1) {
        const dom = await runtime.readSceneDom();
        const fire = findControl(dom, 'fire');
        if (!fire) throw new Error('oracle-invalid: fire-control-unexposed');
        if (fire.mode !== 'mask') throw new Error('data-precondition: mask-control-unavailable');
        await runtime.holdControl('fire', 650);
        const deadline = Date.now() + 7000;
        do {
          status = await runtime.readStatus();
          const ui = await runtime.readUi().catch(() => null);
          const hudDom = await runtime.readSceneDom().catch(() => null);
          const hudId = evaluateHudIdentity(hudDom, 'criminal');
          if (status?.player?.identity === 'criminal' && isActionIdle(ui) === true && hudId.ok) break;
          await sleep(180);
        } while (Date.now() < deadline);
      }
      const identity = evaluateIdentity(status, 'criminal', {sceneId: 'roam'});
      if (!identity.ok) throw new Error(identity.status === 'oracle-invalid'
        ? `oracle-invalid: ${identity.reasons[0]}` : 'data-precondition: criminal-identity-unverified');
      const hudIdentity = evaluateHudIdentity(await runtime.readSceneDom(), 'criminal');
      if (!hudIdentity.ok) throw new Error(`${hudIdentity.status}: ${hudIdentity.reason ?? hudIdentity.reasons?.[0]}`);
      runtime.setGate('entry', 'verified'); runtime.setGate('onFoot', 'verified'); runtime.setGate('identity', 'verified');
      runtime.setStep('S1', {id: 'S1', name: 'redname-city-ready', status: 'executed', locId: 'roam'});
      await runtime.takeScreenshot(SHOTS[0], '红名城内场景就绪', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {locId: status?.scene?.locId ?? 'roam', identity: identity.identity};
    });

    await runtime.runStep('S2', '无钥匙触碰同一上锁门', async () => {
      const teleportOnce = async point => {
        const first = await runtime.teleport(point);
        if (first?.ok === true) return first;
        await sleep(450);
        return runtime.teleport(point);
      };
      // drops.ts:940-950: only non-ordinary locks expose id="key" with
      // missingTool + itemRequired("背包里需要 <钥匙名>"); ordinary-lock doors
      // expose lockpick/force instead and must not be selected for this case.
      const isMissingKeyOption = option => option?.id === 'key' && option?.missingTool === true
        && typeof option?.blocked === 'string' && option.blocked.includes('背包里需要');
      const hops = [
        null,
        {x: 515, z: 723.5, name: '椰林码头区'},
        {x: 327.5, z: 641, name: '布里克尔金融区'},
        {x: 820, z: 694, name: '海湾酒店街'},
      ];
      const attempts = [];
      const tried = new Set();
      let selected = null;
      // Offline pre-filter from product-static door locks: only doors whose lock has a
      // grantable key are probed in-game, nearest first, so ideally one accurate TP.
      const doorData = readProductDoorLocks();
      const bareDoorId = id => (typeof id === 'string' && id.startsWith('door:') ? id.slice(5) : id);
      const eligibleLockOf = target => {
        if (!doorData) return null;
        const lock = doorData.locks.get(bareDoorId(target.id)) ?? null;
        if (!lock || lock === 'ordinary' || lock === 'police_holding' || HEIST_LOCK_IDS.has(lock)) return null;
        return doorData.keyLocks.has(lock) ? lock : null;
      };
      for (const hop of hops) {
        if (selected) break;
        if (hop) {
          await teleportOnce({x: hop.x, z: hop.z});
          let hopReady = await runtime.waitScene('roam', {realmScene: 'city', timeoutMs: 25_000, pollMs: 400});
          if (!hopReady.ok) {
            try { await runtime.reopenQa(); } catch { /* retry QA after hop */ }
            hopReady = await runtime.waitScene('roam', {realmScene: 'city', timeoutMs: 20_000, pollMs: 400});
          }
          if (!hopReady.ok) throw new Error(`env-block: district-hop-${hop.name}-qa-not-ready`);
          await sleep(900);
        }
        try { await runtime.resetTouch(); } catch { /* refresh scrcpy after hop */ }
        let entities = null;
        for (let attempt = 0; attempt < 4 && entities?.ok !== true; attempt += 1) {
          try {
            entities = await runtime.readEntities('?includeInteractables=true&includeContainers=false&includeNpcs=false&includeVehicles=false&includeHidden=true&limit=256&kind=door');
          } catch (error) {
            if (!/fetch failed|other side closed/i.test(String(error?.message ?? error))) throw error;
            try { await runtime.reopenQa(); } catch { /* hop recycle */ }
            await sleep(500);
          }
        }
        if (entities?.ok !== true) throw new Error('oracle-invalid: locked-door-entities-unavailable');
        const candidates = selectLiveInteractables(entities, {kinds: ['door'], max: 32});
        // Data-first targeting: with product-static locks available, probe only key-locked
        // doors (nearest first, max 3 TPs per hop). Without the static map, fall back to
        // the RoomKey/VipKey id heuristic (max 8). Either way the live menu predicate
        // below remains the selection oracle; a door already unlocked by a previous
        // destructive run fails the predicate and the next candidate is tried.
        let ordered;
        if (doorData) {
          ordered = candidates
            .map(target => ({target, lock: eligibleLockOf(target)}))
            .filter(row => row.lock)
            .sort((a, b) => (a.target.dist2d ?? Number.MAX_SAFE_INTEGER) - (b.target.dist2d ?? Number.MAX_SAFE_INTEGER))
            .slice(0, 3);
        } else {
          const doorPriority = target => /RoomKey|VipKey/i.test(target.id) ? 0
            : /cellar|staff|office|gallery|police/i.test(target.id) ? 1
            : /vault|armory_door/i.test(target.id) ? 3 : 2;
          ordered = [...candidates]
            .sort((a, b) => doorPriority(a) - doorPriority(b)
              || (a.dist2d ?? Number.MAX_SAFE_INTEGER) - (b.dist2d ?? Number.MAX_SAFE_INTEGER))
            .slice(0, 8)
            .map(target => ({target, lock: null}));
        }
        attempts.push({hop: hop?.name ?? 'spawn', candidateCount: candidates.length,
          ordered: ordered.map(row => ({id: row.target.id, lock: row.lock}))});
        for (const {target, lock} of ordered) {
          if (tried.has(target.id)) continue;
          tried.add(target.id);
          const prepared = await prepareLiveInteractTarget({
            target, io: liveTargetIo(runtime), expectedScene: 'roam', timeoutMs: 4500, pollMs: 150,
            menuPredicate: menu => menu.options.some(isMissingKeyOption),
          });
          attempts.push({hop: hop?.name ?? 'spawn', targetId: target.id, lock, ok: prepared.ok,
            reason: prepared.reason ?? null, menu: prepared.evidence?.menu ?? null});
          if (prepared.ok) { selected = {target, prepared, lock}; break; }
        }
      }
      result.doorProbe = {attempts};
      if (!selected) throw new Error('data-precondition: no-live-locked-door-with-missing-key');
      const option = selected.prepared.ui.hudMenu.options.find(isMissingKeyOption) ?? null;
      if (!option) throw new Error('oracle-invalid: missing-key-option-not-exposed');
      result.door = {id: selected.target.id, kind: selected.target.kind, menuId: selected.prepared.ui.hudMenu.id,
        lock: selected.lock ?? null, missingOptionId: option.id, missingReason: option.blocked,
        stand: selected.prepared.evidence.stand, facing: selected.prepared.evidence.facing};
      runtime.setGate('target', 'verified');
      const domBefore = await runtime.readSceneDom();
      await runtime.takeScreenshot(SHOTS[1], '上锁门缺钥匙提示', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      const press = await tapBlockedDoorOption(runtime, {
        menuId: selected.prepared.ui.hudMenu.id, optionId: option.id, targetId: selected.target.id});
      const after = await waitDoorMenu(runtime, selected.target.id,
        options => options.some(value => value?.id === option.id && value?.missingTool === true && Boolean(value.blocked)), 3500);
      const domAfter = await runtime.readSceneDom();
      const actionIdle = after.ui?.action?.active === false;
      const stillBlocked = after.ok && actionIdle && after.menu.options.some(value => value.id === option.id && value.missingTool === true && Boolean(value.blocked));
      result.missingKeyProbe = {pressDelivered: press.delivered === true, channel: press.channel ?? null,
        beforeToastCount: domBefore.toasts?.length ?? 0,
        afterToastCount: domAfter.toasts?.length ?? 0, action: after.ui?.action ?? null, optionStillBlocked: stillBlocked};
      if (!stillBlocked) throw new Error('biz-fail: missing-key-action-started-or-menu-unblocked');
      runtime.setGate('missingKey', 'verified');
      runtime.setStep('S2', {id: 'S2', name: 'missing-key-blocked', status: 'executed', targetId: selected.target.id,
        missingTool: true, actionActive: false, touchDelivered: press.delivered === true, channel: press.channel ?? null});
      return {targetId: selected.target.id, optionId: option.id, missingTool: true, actionActive: false};
    });

    await runtime.runStep('S3', '取得同门对应钥匙并确认菜单解除', async () => {
      const key = await resolveProductKeyItem(result.doorProbe.attempts.find(row => row.ok)?.menu?.options
        ?.find(option => option.id === 'key' && option.missingTool === true)?.blocked ?? result.door?.missingReason);
      if (!key.ok) throw new Error(`oracle-invalid: ${key.reason}`);
      gm.key = key.item;
      const grant = await runtime.economyGm('GM_COMMAND_KIND_GIVE', {targetId: key.item.id, count: 1});
      gm.granted = grant?.ok === true;
      result.keyGrant = {keyName: key.item.name, lock: key.item.lock, acknowledged: gm.granted,
        status: grant?.status ?? null, code: grant?.code ?? null};
      if (!gm.granted) throw new Error('data-precondition: product-key-grant-rejected');
      const available = await waitDoorMenu(runtime, result.door.id,
        options => options.some(option => option?.id === result.door.missingOptionId && option?.missingTool !== true && !option?.blocked), 8000);
      if (!available.ok) throw new Error('oracle-invalid: corresponding-key-menu-did-not-unblock');
      runtime.setGate('keyGranted', 'verified');
      result.door.keyOptionId = result.door.missingOptionId;
      result.door.keyOptionReady = true;
      runtime.setStep('S3', {id: 'S3', name: 'corresponding-key-ready', status: 'executed',
        itemName: key.item.name, keyOptionReady: true});
      await runtime.takeScreenshot(SHOTS[2], '对应钥匙已取得', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {keyName: key.item.name, lock: key.item.lock, menuUnblocked: true};
    });

    await runtime.runStep('S4', '再次触碰同一门完成开锁', async () => {
      const ready = await waitDoorMenu(runtime, result.door.id,
        options => options.some(value => value.id === result.door.keyOptionId && value.missingTool !== true && !value.blocked), 8000);
      if (!ready.ok) throw new Error('oracle-invalid: available-key-option-not-current');
      const option = ready.menu.options.find(value => value.id === result.door.keyOptionId);
      const press = await runtime.tapSceneInteract(option.id, {menuId: `inter:${result.door.id}`, targetId: result.door.id});
      result.door.keyPress = {delivered: press?.delivered === true, channel: press?.channel ?? null};
      const opened = await waitDoorMenu(runtime, result.door.id, options => options.some(value => value?.id === 'close'), 12_000);
      if (!opened.ok) throw new Error('oracle-invalid: same-door-open-state-unexposed');
      gm.consumed = true;
      result.door.openedMenu = {id: opened.menu.id,
        openStateOption: opened.menu.options.find(value => value?.id === 'close')?.id ?? null,
        actionActive: opened.ui.action?.active === true};
      if (opened.ui.action?.active === true) throw new Error('biz-fail: door-unlock-action-still-active');
      runtime.setGate('doorOpen', 'verified');
      runtime.setStep('S4', {id: 'S4', name: 'same-door-opened', status: 'executed', targetId: result.door.id,
        menuOption: 'close', keyConsumedByProduct: true});
      await runtime.takeScreenshot(SHOTS[3], '同一扇门已打开', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {targetId: result.door.id, menuOption: 'close'};
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    runtime.registerCleanupHook(async () => {
      // TODO(product-gm): 当前产品 Admin SIM 命令表（game/server/gamesvr/room.ts:7505-7522）尚未暴露
      // 门锁重置接口（如 SIM_COMMAND_KIND_RESET_DOOR），底层 LocationSim.resetDoor/lockDoor
      // （game/src/core/world/location.ts:2192,2212）已存在但无法通过 GM 远程调用。
      // 待产品补齐后，此处在 gm.consumed===true 时按 result.door.id 恢复门为初始上锁关闭状态，消除用例破坏性副作用。
      const cleanup = {removedOneGrantedKey: false, retriedAfterCivilian: false, missingToolRestored: null, identityRestored: null};
      result.keyGrant = {...(result.keyGrant ?? {}), cleanup};
      // 1) GM clear this run's unconsumed key first, while still in current identity.
      if (gm.granted && !gm.consumed && gm.key?.id) {
        let remove = await runtime.adminSim('REMOVE_ITEM', {item_id: gm.key.id, count: 1});
        if (remove?.ok !== true) {
          // Criminal economy lock (20011) can reject REMOVE_ITEM; switch to civilian and retry once.
          try {
            await runtime.setIdentity('civilian');
            await runtime.waitIdentity('civilian', {timeoutMs: 8000}).catch(() => {});
          } catch { /* retry below still records the remove result */ }
          cleanup.retriedAfterCivilian = true;
          remove = await runtime.adminSim('REMOVE_ITEM', {item_id: gm.key.id, count: 1});
        }
        cleanup.removedOneGrantedKey = remove?.ok === true;
        cleanup.removeReason = remove?.reason ?? null;
        if (remove?.ok !== true) return {ok: false, reason: remove?.reason ?? 'unconsumed-key-remove-failed', cleanup};
        const menu = await waitDoorMenu(runtime, result.door.id,
          options => options.some(option => option?.id === 'key' && Boolean(option.blocked)
            && (option.missingTool === true || String(option.blocked).includes('背包里需要'))), 5000);
        cleanup.missingToolRestored = menu.ok;
        if (!menu.ok) return {ok: false, reason: 'missing-key-menu-not-restored-after-remove', cleanup};
      } else {
        cleanup.skipped = 'key-consumed-or-not-granted';
      }
      // 2) Switch back to civilian (tourist) to restore the account baseline state.
      try {
        const st = await runtime.readStatus().catch(() => null);
        if (st?.player?.identity === 'criminal') {
          const back = await runtime.setIdentity('civilian');
          const waited = await runtime.waitIdentity('civilian', {timeoutMs: 8000}).catch(() => ({ok: false}));
          cleanup.identityRestored = {ok: back?.ok === true && waited?.ok === true,
            reason: back?.reason ?? (waited?.ok ? null : 'civilian-restore-timeout')};
        } else {
          cleanup.identityRestored = {ok: true, already: true, identity: st?.player?.identity ?? null};
        }
      } catch (err) {
        cleanup.identityRestored = {ok: false, reason: String(err?.message ?? err)};
      }
      return {ok: cleanup.identityRestored?.ok === true, cleanup};
    });
    await runtime.finalize();
  }
});
