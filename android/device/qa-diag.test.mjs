/**
 * Offline contract tests for qa-diag.mjs projections and forward ownership.
 *
 * Uses synthetic QA payloads and injectable ADB runners only: no device, ADB or
 * network is touched. Each async case varies one creation/reconciliation result
 * to pin forward ownership, cancellation and cleanup fail-closed rules.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { extractQaStoryProbe, projectQaStatus, projectQaUi, projectQaEntities, withQaDiag, createQaDiagChannel,
  QA_FORWARD_TIMEOUT_MS, parseForwardLines, diffForwards } from './qa-diag.mjs';
import { resolveAndroidRunPolicy, createTimingRecorder, createTaskTracker } from '../framework/runtime-policy.mjs';

const account = 'mobile-account-01';
const accountTag = `sha256:${createHash('sha256').update(account).digest('hex').slice(0,12)}`;
const baselineForward = 'device tcp:1111 tcp:18790';

function status(extra = {}) {
  return {
    ok: true,
    timestampMs: 1700000000000,
    host: { kind: 'hybrid-scene', hybrid: { mode: 'online', host3dWorldReady: true } },
    connection: { hasServer: true, remote: true, openid: account, realmId: null, realmScene: 'prison' },
    scene: { locId: 'prison', locKind: 'prison' },
    player: { id: 4, alive: true, grounded: true, x: 25, y: 8.4, z: 23.5 },
    guide: { step: null, done: [] },
    story: {
      kol: 0, prison_spit: 0, prison_escaped: 0,
      reach: { tattooist: 'reachable', prison_spit: 'reachable', exit_e: 'blocked' },
    },
    ...extra,
  };
}

test('qa story probe stays oracle-invalid when status omits story fields', () => {
  const projected = projectQaStatus(status({ story: undefined }));
  assert.equal(projected.ok, true);
  assert.deepEqual(projected.fieldsExposedByQaStatus, {
    hasLoc: true, hasKol: false, hasPrisonSpit: false, hasPrisonEscaped: false, hasReach: false, hasOpenid: true,
  });
  assert.equal(projected.story.kol, null);
});

test('qa story probe projects nested stats and aliases, then sanitizes sensitive data', () => {
  const input = status({
    connection: { hasServer: true, openid: account, realmScene: 'prison', token: 'never-leak' },
    player: { id: 4, alive: true, stats: { kol: 2, spit: 1, escaped: 0 } },
    story: undefined,
  });
  input.reach = { tattooist: 'reachable', prison_spit: 'unavailable', exit_e: 'blocked' };
  const probe = extractQaStoryProbe(input);
  assert.equal(probe.kol, 2);
  assert.equal(probe.prisonSpit, 1);
  assert.deepEqual(probe.reach, { tattooist: 'reachable', prison_spit: 'unavailable', exit_e: 'blocked' });
  const projected = projectQaStatus(input);
  assert.equal(projected.connection.accountTag, accountTag);
  assert.equal(JSON.stringify(projected).includes(account), false);
  assert.equal(JSON.stringify(projected).includes('never-leak'), false);
});

test('qa story probe rejects malformed reach state and partial reach maps', () => {
  const input = status();
  input.story.reach = { tattooist: 'reachable', prison_spit: 'bogus', exit_e: 'blocked' };
  const projected = projectQaStatus(input);
  assert.equal(projected.fieldsExposedByQaStatus.hasReach, false);
  assert.equal(projected.story.reach.prison_spit, null);
});

test('QA UI projection keeps bounded controls/device centers and drops private/unknown fields', () => {
  const raw = {
    ok: true, panelsOpen: true, topPanel: 'confirmDialog', token: 'must-not-leak',
    panelCloseRect: { x: 1, y: 2, w: 3, h: 4, cx: 2.5, cy: 4, devCx: 5, devCy: 8 },
    panelButtons: [
      { index: 0, text: '退出到主菜单', rect: { x: 10, y: 20, w: 120, h: 44, cx: 70, cy: 42, devCx: 140, devCy: 84, private: 'drop' }, extra: 'drop' },
      { index: 1, text: 'x'.repeat(100), rect: { x: 1 } },
    ],
  };
  const ui = projectQaUi(raw);
  assert.equal(ui.ok, true);
  assert.equal(ui.topPanel, 'confirmDialog');
  assert.equal(ui.panelsOpen, true);
  assert.equal(ui.controls.length, 2);
  assert.equal(ui.controls[0].text, '退出到主菜单');
  assert.deepEqual(ui.controls[0].rect, { x: 10, y: 20, w: 120, h: 44, cx: 70, cy: 42, devCx: 140, devCy: 84 });
  assert.equal(ui.controls[1].rect, null);
  assert.equal(ui.controls[1].text.length, 60);
  assert.equal(JSON.stringify(ui).includes('must-not-leak'), false);
  assert.equal(JSON.stringify(ui).includes('private'), false);
  assert.equal(projectQaUi({ ok: false, reason: 'off' }).ok, false);
});

test('QA UI projection preserves sanitized dialogue/hud/interact semantics and drops unknown fields', () => {
  const raw = {
    ok: true, panelsOpen: true, topPanel: 'dialogue', private: 'drop',
    dialogue: {
      open: true, speaker: '烙印经纪人', line: 'x'.repeat(500), typing: true, optionsVisible: false,
      answers: [{index: 0, id: 'opt-0', text: '行吧……', hint: 'h', disabled: false, locked: false, selected: false,
        rect: {x: 800, y: 400, w: 300, h: 60, cx: 950, cy: 430, devCx: 1900, devCy: 860, secret: 'drop'}, secret: 'drop'}],
      subtitleRect: {x: 100, y: 800, w: 900, h: 200, cx: 550, cy: 900, devCx: 1100, devCy: 1800},
    },
    hudMenu: {id: 'inter:tattooist', title: '烙印经纪人', selectedIndex: 0, private: 'drop',
      options: [{index: 0, id: 'speak', targetId: null, text: '交谈', seconds: 0, hold: false, blocked: null, missingTool: false, private: 'drop'}]},
    hudTargets: [{id: 'inter:tattooist', title: '烙印经纪人', optionCount: 1, private: 'drop'}],
    touchControls: {stickRect: null, vehicleRect: null,
      interactRects: [{index: 0, slot: 'interact', text: '烙印经纪人 交谈', rect: {x: 700, y: 300, w: 280, h: 70, cx: 840, cy: 335, devCx: 1680, devCy: 670}, private: 'drop'}]},
  };
  const ui = projectQaUi(raw);
  assert.equal(ui.ok, true);
  assert.equal(ui.dialogue.open, true);
  assert.equal(ui.dialogue.speaker, '烙印经纪人');
  assert.equal(ui.dialogue.line.length, 400);
  assert.equal(ui.dialogue.answers[0].text, '行吧……');
  assert.equal(ui.dialogue.answers[0].rect.devCx, 1900);
  assert.equal(ui.hudMenu.id, 'inter:tattooist');
  assert.equal(ui.hudMenu.options[0].id, 'speak');
  assert.equal(ui.hudTargets[0].id, 'inter:tattooist');
  assert.equal(ui.interactRects[0].text, '烙印经纪人 交谈');
  assert.equal(ui.touchControls.interactRects[0].rect.devCx, 1680);
  assert.equal(JSON.stringify(ui).includes('private'), false);
  assert.equal(JSON.stringify(ui).includes('secret'), false);
  assert.equal(projectQaUi({ok: true}).dialogue, null);
  assert.equal(projectQaUi({ok: true}).hudMenu, null);
  assert.deepEqual(projectQaUi({ok: true}).hudTargets, []);
});

test('QA bridge surfaces cleanup failure and removes only its allocated forward', async () => {
  const calls=[];
  const adbRunner=(_adb,_serial,args)=>{calls.push(args);if(args[1]==='tcp:0')return '12345';throw Error('remove failed')};
  await assert.rejects(withQaDiag({adb:'fake',serial:'device',adbRunner},async()=>true),/cleanup unverified/);
  assert.deepEqual(calls[1],['forward','--remove','tcp:12345']);
});

test('QA forward create and remove carry an explicit bounded timeout', async () => {
  const policy = resolveAndroidRunPolicy({});
  assert.equal(QA_FORWARD_TIMEOUT_MS, policy.qa.forward.createMs);
  const calls=[];
  const adbRunner=(_adb,_serial,args,opts)=>{
    calls.push({args,opts});
    if(args[1]==='tcp:0')return '4242';
    return '';
  };
  await withQaDiag({adb:'fake',serial:'device',adbRunner,forwardTimeoutMs:123},async()=>true);
  assert.deepEqual(calls.map(c=>c.opts),[{timeout:123},{timeout:123}]);
  assert.deepEqual(calls.map(c=>c.args[1]),['tcp:0','--remove']);
});

test('forward table parsing and diff only attribute new QA-port forwards', () => {
  const before = parseForwardLines([baselineForward, 'garbage']);
  const after = parseForwardLines([baselineForward, 'device tcp:9001 tcp:18790', 'device tcp:9002 tcp:9999']);
  assert.deepEqual(before, [{local:'tcp:1111', remote:'tcp:18790'}]);
  assert.deepEqual(diffForwards(after, before), [
    {local:'tcp:9001', remote:'tcp:18790'},
    {local:'tcp:9002', remote:'tcp:9999'},
  ]);
});

test('async QA forward create is cancellable and reconciles an empty diff', async () => {
  const policy = resolveAndroidRunPolicy({});
  const calls=[];
  const controller=new AbortController();
  let createStarted;
  const createGate = new Promise(resolve => { createStarted = resolve; });
  const adbRunnerAsync=(_adb,_serial,args,opts)=>{
    calls.push({args,opts});
    if(args[1]==='--list')return Promise.resolve(baselineForward);
    if(args[1]==='tcp:0'){
      createStarted();
      return new Promise((_resolve,reject)=>{
        opts.signal.addEventListener('abort',()=>reject(new Error('create-aborted')),{once:true});
      });
    }
    return Promise.resolve('');
  };
  const timing=createTimingRecorder();
  const pending=withQaDiag({adb:'fake',serial:'device',mode:'async',signal:controller.signal,
    adbRunnerAsync,timing},async()=>true);
  await createGate;
  controller.abort();
  await assert.rejects(pending,/qa forward result indeterminate/);
  assert.deepEqual(calls.map(call=>call.args[1]),['--list','tcp:0','--list']);
  assert.equal(calls[1].opts.timeout,policy.qa.forward.createMs);
  assert.equal(calls[1].opts.signal,controller.signal);
  assert.equal(calls.some(call=>call.args[1]==='--remove'),false);
  assert.deepEqual(timing.drain().map(row=>row.label),['qa.forward.baseline','qa.forward.create','qa.forward.reconcile','qa.forward.ownership.diff','qa.forward.ownership','qa.forward.cleanup.result']);
});

test('async QA forward cleanup uses an independent bounded signal and records final status', async () => {
  const policy = resolveAndroidRunPolicy({});
  const calls=[];
  const controller=new AbortController();
  const adbRunnerAsync=(_adb,_serial,args,opts)=>{
    calls.push({args,opts});
    if(args[1]==='--list')return Promise.resolve(baselineForward);
    return Promise.resolve(args[1]==='tcp:0'?'7777':'');
  };
  const timing=createTimingRecorder();
  await assert.rejects(withQaDiag({adb:'fake',serial:'device',mode:'async',signal:controller.signal,
    adbRunnerAsync,timing},async()=>{controller.abort();return 'done';}),/aborted/);
  assert.deepEqual(calls.map(call=>call.args[1]),['--list','tcp:0','--remove']);
  assert.deepEqual(calls[2].args.slice(2),['tcp:7777']);
  assert.notEqual(calls[2].opts.signal,controller.signal);
  assert.equal(calls[2].opts.signal.aborted,false);
  assert.equal(calls[2].opts.timeout,policy.qa.forward.removeMs);
  assert.equal(timing.records().some(row=>row.label==='qa.forward.cleanup.result'&&row.status==='verified'),true);
});

test('indeterminate create with several new forwards is unverified and removes nothing', async () => {
  const calls=[];
  let listCount=0;
  const adbRunnerAsync=(_adb,_serial,args)=>{
    calls.push(args);
    if(args[1]==='--list')return Promise.resolve(baselineForward + (listCount++ ? '\ndevice tcp:9001 tcp:18790\ndevice tcp:9002 tcp:18790' : ''));
    if(args[1]==='tcp:0')return Promise.reject(new Error('create-timeout'));
    return Promise.resolve('');
  };
  const timing=createTimingRecorder();
  await assert.rejects(withQaDiag({adb:'fake',serial:'device',mode:'async',adbRunnerAsync,timing},async()=>true),
    /qa forward result indeterminate/);
  assert.equal(calls.some(args=>args[1]==='--remove'),false);
  assert.equal(timing.records().some(row=>row.label==='qa.forward.ownership'&&row.status==='unverified'),true);
});

test('indeterminate create with one new forward is unverified and still removes nothing', async () => {
  const calls=[];
  let listCount=0;
  const adbRunnerAsync=(_adb,_serial,args)=>{
    calls.push(args);
    if(args[1]==='--list')return Promise.resolve(baselineForward + (listCount++ ? '\ndevice tcp:9001 tcp:18790' : ''));
    if(args[1]==='tcp:0')return Promise.reject(new Error('create-timeout'));
    return Promise.resolve('');
  };
  const timing=createTimingRecorder();
  await assert.rejects(withQaDiag({adb:'fake',serial:'device',mode:'async',adbRunnerAsync,timing},async()=>true),
    /qa forward result indeterminate/);
  assert.deepEqual(calls.filter(args=>args[1]==='--remove'),[]);
  assert.equal(timing.records().some(row=>row.label==='qa.forward.ownership.diff'&&row.status==='1'),true);
  assert.equal(timing.records().some(row=>row.label==='qa.forward.ownership'&&row.status==='unverified'),true);
  assert.equal(timing.records().some(row=>row.label==='qa.forward.cleanup.result'&&row.status==='not-deleted-unverified'),true);
});

test('unavailable forward baseline stops before create', async () => {
  const calls=[];
  const adbRunnerAsync=(_adb,_serial,args)=>{
    calls.push(args);
    if(args[1]==='--list')return Promise.reject(new Error('list-failed'));
    return Promise.resolve('');
  };
  await assert.rejects(withQaDiag({adb:'fake',serial:'device',mode:'async',adbRunnerAsync},async()=>true),
    /qa forward baseline unavailable/);
  assert.deepEqual(calls.map(args=>args[1]),['--list']);
});

test('async QA operation is tracked until terminal state', async () => {
  const tracker=createTaskTracker();
  const adbRunnerAsync=(_adb,_serial,args)=>{
    if(args[1]==='--list')return Promise.resolve(baselineForward);
    if(args[1]==='tcp:0')return Promise.resolve('4242');
    return Promise.resolve('');
  };
  await withQaDiag({adb:'fake',serial:'device',mode:'async',adbRunnerAsync,tracker},async()=>true);
  await tracker.settle();
  assert.deepEqual(tracker.records().map(row=>row.status),['done']);
});

test('persistent QA channel reuses an owned base and rejects unsafe routes', async () => {
  const calls=[];
  const fetchImpl=async (url,{signal})=>{
    assert.ok(signal);
    calls.push(url);
    return new Response(JSON.stringify({ok:true,url}),{status:200});
  };
  const channel=createQaDiagChannel({base:'http://127.0.0.1:41234',timeoutMs:100,fetchImpl});
  assert.equal((await channel.get('/__qa/status')).ok,true);
  await channel.get('/__qa/host');
  await channel.get('/__qa/ping');
  await channel.get('/__qa/stand?id=tattooist');
  await channel.get('/__qa/path?x=64&y=8.4&z=17.95');
  await channel.get('/__qa/trajectory?since=1&limit=64');
  await channel.get('/__qa/entities');
  await channel.get('/__qa/entities?includeVehicles=true&limit=64');
  assert.equal(calls.length,8);
  assert.equal(calls[0],'http://127.0.0.1:41234/__qa/status');
  assert.equal(calls[4],'http://127.0.0.1:41234/__qa/path?x=64&y=8.4&z=17.95');
  assert.equal(calls[7],'http://127.0.0.1:41234/__qa/entities?includeVehicles=true&limit=64');
  await assert.rejects(channel.get('/__qa/unknown'),/qa route invalid/);
  await assert.rejects(channel.get('/__qa/status?x=1'),/qa route invalid/);
  await assert.rejects(channel.get('/__qa/entities?x=1;drop'),/qa route invalid/);
  await assert.rejects(channel.get('http://evil.example/__qa/status'),/qa route invalid/);
  assert.throws(()=>createQaDiagChannel({base:'http://example.com'}),/qa channel base invalid/);
  assert.throws(()=>createQaDiagChannel({base:'http://127.0.0.1:41234',fetchImpl:null}),/qa channel fetch unavailable/);
});

test('QA entities projection keeps bounded ids/kinds/coords/vehicle doors and drops unknown fields', () => {
  const raw = {
    ok:true, locSeq:7, locId:'motel', secret:'drop-me',
    playerPos:{x:111, y:2.08, z:288.8, grounded:true, camYaw:3.1416, charYaw:3.1416, extra:'drop'},
    counts:{npcs:1, containers:0, interactables:2, vehicles:1},
    npcs:[{id:'npc-1', name:'莱尼', kind:'human', faction:'free', alive:true, hp:100, maxHp:100,
      x:110.8, y:2.08, z:279.4, yaw:0, speed2d:0, grounded:true, cuffed:false, surrendered:false,
      dist2d:9.4, dist3d:9.4, token:'drop'}],
    containers:[],
    interactables:[
      {id:'lenny', kind:'lenny', label:'莱尼', enabled:true, hidden:false, x:110.8, y:2.08, z:279.4,
        yaw:0, radius:4.2, zone:null, pairedInter:null, isContainer:false, emptyOrSearched:null,
        locked:null, canInteractNow:false, blockReason:'离目标太远', dist2d:9.4, dist3d:9.4, unknown:'drop'},
      {id:'motel_parking', kind:'parking', label:'提车终端', enabled:true, hidden:false,
        x:130.05, y:1.48, z:295.35, yaw:null, radius:3, canInteractNow:true, blockReason:null},
    ],
    vehicles:[{id:'car-1', uid:'uid-1', defId:'rental', mine:true, owner:'player',
      x:130, y:1.48, z:295, yaw:1.2, door:{x:129.2, z:294.5}, body:[2.1,1.0,4.3],
      speed:0, hp:100, destroyed:false, driverId:null, dist2d:0.8, raw:'drop'}],
  };
  const out = projectQaEntities(raw);
  assert.equal(out.ok, true);
  assert.equal(out.locSeq, 7);
  assert.equal(out.locId, 'motel');
  assert.equal(out.secret, undefined);
  assert.deepEqual(out.playerPos, {x:111, y:2.08, z:288.8, grounded:true, camYaw:3.1416, charYaw:3.1416});
  assert.equal(out.interactables.length, 2);
  assert.equal(out.interactables[0].id, 'lenny');
  assert.equal(out.interactables[0].canInteractNow, false);
  assert.equal(out.interactables[0].blockReason, '离目标太远');
  assert.equal(out.interactables[0].unknown, undefined);
  assert.equal(out.interactables[1].id, 'motel_parking');
  assert.equal(out.interactables[1].canInteractNow, true);
  assert.equal(out.vehicles.length, 1);
  assert.equal(out.vehicles[0].uid, 'uid-1');
  assert.equal(out.vehicles[0].mine, true);
  assert.deepEqual(out.vehicles[0].door, {x:129.2, z:294.5});
  assert.deepEqual(out.vehicles[0].body, [2.1, 1, 4.3]);
  assert.equal(out.vehicles[0].raw, undefined);
  assert.equal(out.npcs[0].token, undefined);
});

test('QA entities projection keeps numeric product npc ids as decimal strings', () => {
  // RN-040 regression: hybrid QA returns numeric character ids; string-only
  // projection collapsed every npc id to '' so a fresh GM camper looked
  // already-seen and spawnSurrenderedTarget timed out.
  const out = projectQaEntities({ok:true, npcs:[
    {id: 12345, botId: 678, kind:'bot', faction:'criminal', alive:true, dist2d:10, vehicleId: 9},
    {id: 'npc-2', kind:'npc', faction:'npc', alive:true, dist2d:43},
  ], containers:[], interactables:[], vehicles:[]});
  assert.equal(out.npcs[0].id, '12345');
  assert.equal(out.npcs[0].botId, '678');
  assert.equal(out.npcs[0].vehicleId, '9');
  assert.equal(out.npcs[1].id, 'npc-2');
});

test('QA entities projection fails closed and bounds oversized arrays / non-finite fields', () => {
  assert.deepEqual(projectQaEntities({ok:false, reason:'not_in_scene'}), {ok:false, reason:'not_in_scene'});
  assert.deepEqual(projectQaEntities(null), {ok:false, reason:'entities-unavailable'});
  const many = Array.from({length:300}, (_,i) => ({id:`it-${i}`, kind:'parking', x:NaN, y:i, z:0}));
  const out = projectQaEntities({ok:true, locSeq:'bad', interactables:many, vehicles:[{id:'v', door:{x:'bad', z:1}, body:[1,2]}]});
  assert.equal(out.ok, true);
  assert.equal(out.locSeq, null);
  assert.equal(out.interactables.length, 256);
  assert.equal(out.interactables[0].x, null);
  assert.equal(out.interactables[0].y, 0);
  assert.deepEqual(out.vehicles[0].door, {x:null, z:1});
  assert.equal(out.vehicles[0].body, null);
});

test('QA status projects authoritative player.identity and action-progress fields', () => {
  const raw = status({player: {id: 4, alive: true, grounded: true, x: 25, y: 8.4, z: 23.5, faction: 'civilian', hp: 88, maxHp: 100, crouched: false, sprinting: false, cuffed: false, surrendered: false, vehicleId: 'veh-1', drivingUid: null, camYaw: 1.2, charYaw: 1.1}});
  const projected = projectQaStatus(raw);
  assert.equal(projected.player.identity, 'civilian');
  assert.equal(projected.player.faction, 'civilian');
  assert.equal(projected.player.hp, 88);
  assert.equal(projected.player.maxHp, 100);
  assert.equal(projected.player.godMode, null);
  assert.equal(projected.player.vehicleId, 'veh-1');
  assert.equal(projectQaStatus(status({player: {...raw.player, godMode: true}})).player.godMode, true);
  const ui = projectQaUi({ok: true, action: {active: true, kind: 'maskUp', method: null, label: '正在戴上面具', t: 0.5, dur: 3, progress: 0.17, hold: false, canMove: false, targetInterId: null, secret: 'drop'}});
  assert.equal(ui.action.active, true);
  assert.equal(ui.action.kind, 'maskUp');
  assert.equal(ui.action.dur, 3);
  assert.equal(JSON.stringify(ui).includes('secret'), false);
  assert.equal(projectQaUi({ok: true}).action, null);
});

test('projectQaStatus bounds the product wallet snapshot and keeps nulls when absent', () => {
  const base = status();
  const wallet = {cash: 100000, deposit: 500000, bankOpen: true,
    lennyDebt: 1000000, lennyCash: 25000, treeCount: 7};
  const withWallet = {...base, player: {...base.player, wallet}};
  const p = projectQaStatus(withWallet).player;
  assert.deepEqual(p.wallet, {cash: 100000, deposit: 500000, bankOpen: true,
    lennyDebt: 1000000, lennyCash: 25000, treeCount: 7});
  assert.equal(projectQaStatus(status()).player.wallet, null);
  const partial = projectQaStatus({...base, player: {...base.player, wallet: {cash: 'x', deposit: 1}}}).player.wallet;
  assert.equal(partial.cash, null);
  assert.equal(partial.bankOpen, null);
});
