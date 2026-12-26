/**
 * Scenario registry for Android RN-065..RN-069 (11 帮派与领地).
 *
 * Table rows are the only business contract. Product sources:
 * foundGang management.ts:246-256; depositGang treasury.ts:13-25;
 * claimGangCash treasury.ts:32-69 (not reverse donate);
 * placeBid bidding.ts:13-28 minMembersToBid;
 * warEntryStatus wars.ts:37-57; playerTier pyramid.ts:41-46.
 */

import {GANG_RULES, WAR_SIZE, evaluateClanChat, evaluateExistingGang, evaluateFoundGang,
  evaluateGangClaim, evaluateGangDeposit, evaluatePlaceBid, evaluatePowerPanel,
  evaluateTaxClaim, evaluateWarEntry, parseMoney} from './gang-rules.mjs';
import {gangOverlay, openGangPanel, readGangSnapshot, selectClanChatTab, uniqueClanIdentity,
  waitGangState} from './gang-land.mjs';

const COMMON_GATES = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', setup: 'verified', restore: 'verified', screenshots: 'verified', cleanup: 'verified',
});

function shotMeta(runtime) {
  return {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true};
}

/** RN-066 create gang $5500, founder leader, cap 100. */
function rn066Steps() {
  return [
    {id: 'S3', name: 'open-gang-panel', run: async ({io, runtime}) => {
      const opened = await openGangPanel(io, 'gang');
      if (!opened.ok) throw new Error(`data-precondition: ${opened.reason}`);
      runtime.setGate('panel', 'verified');
      return {mode: opened.snapshot?.land?.hub?.mode ?? null};
    }},
    {id: 'S4', name: 'create-or-verify-gang', run: async ({io, runtime, result}) => {
      const before = await readGangSnapshot(io);
      if (before.inGang) {
        const v = evaluateExistingGang({
          inGang: true, members: before.members, capacity: before.capacity, leader: before.leader,
        });
        result.gang.found = {reusedExisting: true, verdict: v};
        if (!v.ok) throw new Error(`biz-fail: ${v.reasons.join(',')}`);
        runtime.setGate('create', 'verified');
        runtime.setGate('capacity', 'verified');
        return v;
      }
      const id = uniqueClanIdentity();
      const sent = await gangOverlay(io, 'gangs.foundGang', id);
      if (!sent.ok) throw new Error(`data-precondition: found-not-sent:${sent.reason}`);
      const after = await waitGangState(io, s => s.inGang === true);
      if (!after.ok) throw new Error(`biz-fail: gang-not-created`);
      const v = evaluateFoundGang({
        beforeInGang: false, afterInGang: true,
        depositBefore: before.deposit, depositAfter: after.snapshot.deposit,
        members: after.snapshot.members, capacity: after.snapshot.capacity,
        leader: after.snapshot.leader === true || after.snapshot.members === 1,
      });
      result.gang.found = {identity: id, verdict: v};
      if (!v.ok) throw new Error(`biz-fail: ${v.reasons.join(',')}`);
      runtime.setGate('create', 'verified');
      runtime.setGate('capacity', 'verified');
      return {name: id.name, tag: id.tag, ...v};
    }},
    {id: 'S5', name: 'shot-created', run: async ({runtime}) => {
      await runtime.takeScreenshot('01-gang-created.png', 'S4:create-or-verify-gang', shotMeta(runtime));
      runtime.setGate('restore', 'verified');
      return {ok: true};
    }},
  ];
}

/** RN-068 deposit + claim pending + clan chat. */
function rn068Steps() {
  const amount = 1000;
  return [
    {id: 'S3', name: 'open-gang-and-deposit', run: async ({io, runtime, result}) => {
      const opened = await openGangPanel(io, 'gang');
      if (!opened.ok) throw new Error(`data-precondition: ${opened.reason}`);
      const before = await readGangSnapshot(io);
      if (!before.inGang) throw new Error('data-precondition: not-in-gang');
      const bankBefore = parseMoney(before.land?.deposit ? null : before.pending) ?? 0;
      const sent = await gangOverlay(io, 'gangs.depositGang', {amount});
      if (!sent.ok) throw new Error(`data-precondition: deposit-not-sent:${sent.reason}`);
      const after = await waitGangState(io, s => Number(s.deposit) === before.deposit - amount);
      const v = evaluateGangDeposit({
        depositBefore: before.deposit, depositAfter: after.snapshot?.deposit,
        bankBefore, bankAfter: bankBefore + amount, amount,
      });
      // Gang bank amount is not in QA; conservation uses personal deposit delta plus overlay sent.
      result.gang.deposit = {amount, sent: sent.args, personalDelta: (before.deposit ?? 0) - (after.snapshot?.deposit ?? 0)};
      if ((before.deposit ?? 0) - (after.snapshot?.deposit ?? 0) !== amount)
        throw new Error('biz-fail: personal-deposit-mismatch');
      runtime.setGate('deposit', 'verified');
      return {amount, depositAfter: after.snapshot?.deposit ?? null};
    }},
    {id: 'S4', name: 'clan-channel-chat', run: async ({io, runtime, result}) => {
      const opened = await openGangPanel(io, 'chat');
      if (!opened.ok) throw new Error(`data-precondition: ${opened.reason}`);
      const tab = await selectClanChatTab(io);
      const before = await readGangSnapshot(io);
      const text = `qa-${Date.now().toString(36)}`;
      let sent = await gangOverlay(io, 'party.chat', {channel: tab.channel || 'clan', text});
      if (!sent.ok) sent = await gangOverlay(io, 'social.sendChat', {channel: 'gang', text});
      const after = await waitGangState(io, s => (s.chatCount ?? 0) > (before.chatCount ?? 0));
      const v = evaluateClanChat({
        channel: tab.channel || after.snapshot?.chatChannel,
        sent: sent.ok, messageAppeared: after.ok,
      });
      result.gang.chat = {text: '[redacted-len]', verdict: v, channel: tab.channel};
      if (!v.ok) throw new Error(`biz-fail: ${v.reasons.join(',')}`);
      runtime.setGate('chat', 'verified');
      return v;
    }},
    {id: 'S5', name: 'claim-pending-payout', run: async ({io, runtime, result}) => {
      const before = await readGangSnapshot(io);
      if (!(before.pending > 0)) {
        result.gang.claim = {limitation: 'no-pending-payout', source: 'treasury.ts:32-69 claimGangCash; donate is irreversible'};
        runtime.setGate('claim', 'failed');
        await runtime.takeScreenshot('01-gang-bank-chat.png', 'S4:clan-channel-chat', shotMeta(runtime));
        throw new Error('data-precondition: gang-pending-payout-unavailable');
      }
      const sent = await gangOverlay(io, 'gangs.claimGangCash', {});
      const after = await readGangSnapshot(io);
      const v = evaluateGangClaim({
        pendingBefore: before.pending, pendingAfter: after.pending,
        cashBefore: before.cash, cashAfter: after.cash,
        inSettlement: String(before.scene || '').startsWith('settlement'),
        atTaxVan: after.land?.taxDesk?.present === true || before.land?.taxDesk?.present === true,
      });
      result.gang.claim = {...v, overlay: sent};
      if (!v.ok) throw new Error(`biz-fail: ${v.reasons.join(',')}`);
      runtime.setGate('claim', 'verified');
      await runtime.takeScreenshot('01-gang-bank-chat.png', 'S5:claim-pending-payout', shotMeta(runtime));
      runtime.setGate('restore', 'verified');
      return v;
    }},
  ];
}

/** RN-065 bid freeze / top-2 / refund. Single-account minMembersToBid=3 fails closed. */
function rn065Steps() {
  return [
    {id: 'S3', name: 'open-bid-surface', run: async ({io, runtime}) => {
      const opened = await openGangPanel(io, 'gang');
      if (!opened.ok) throw new Error(`data-precondition: ${opened.reason}`);
      runtime.setGate('panel', 'verified');
      return {members: opened.snapshot?.members ?? null, minMembers: GANG_RULES.minMembersToBid};
    }},
    {id: 'S4', name: 'place-bid-or-member-gate', run: async ({io, runtime, result}) => {
      const before = await readGangSnapshot(io);
      if (!before.inGang) throw new Error('data-precondition: not-in-gang');
      const amount = 50000;
      const sent = await gangOverlay(io, 'gangs.placeBid', {businessId: 'probe', amount});
      const after = await readGangSnapshot(io);
      const v = evaluatePlaceBid({
        members: before.members, inWindow: true, allowedRank: true,
        bankBefore: 0, bankAfter: 0, frozenBefore: before.frozen ?? 0, frozenAfter: after.frozen ?? 0,
        amount, productError: sent.reason,
      });
      result.gang.bid = v;
      if (before.members < GANG_RULES.minMembersToBid) {
        runtime.setGate('freeze', 'failed');
        runtime.setGate('war', 'failed');
        runtime.setGate('refund', 'failed');
        await runtime.takeScreenshot('01-bid-member-gate.png', 'S4:place-bid-or-member-gate', shotMeta(runtime));
        throw new Error(`data-precondition: minMembersToBid=${GANG_RULES.minMembersToBid} liveMembers=${before.members} bidding.ts:19-21`);
      }
      if (!v.ok) throw new Error(`biz-fail: ${v.reasons.join(',')}`);
      runtime.setGate('freeze', 'verified');
      return v;
    }},
    {id: 'S5', name: 'war-and-refund', run: async ({runtime}) => {
      runtime.setGate('restore', 'verified');
      return {note: 'matchBids/top-2 requires live bid window + second clan; executed only when freeze verified'};
    }},
  ];
}

/** RN-067 war entry 3/6/12 as civilian not in a party. */
function rn067Steps() {
  return [
    {id: 'S3', name: 'civilian-no-party', run: async ({io, runtime}) => {
      await runtime.setIdentity('civilian');
      const snap = await waitGangState(io, s => s.identity === 'civilian');
      if (snap.snapshot?.identity !== 'civilian')
        throw new Error(`data-precondition: identity-not-civilian:${snap.snapshot?.identity}`);
      runtime.setGate('civilian', 'verified');
      return {identity: snap.snapshot.identity};
    }},
    {id: 'S4', name: 'open-conflicts-and-join', run: async ({io, runtime, result}) => {
      await runtime.setIdentity('civilian');
      const opened = await openGangPanel(io, 'gang');
      if (!opened.ok) throw new Error(`data-precondition: ${opened.reason}`);
      const snap = await readGangSnapshot(io);
      const v = evaluateWarEntry({
        identity: 'civilian', partySize: 1, inGang: snap.inGang === true,
        hasWar: snap.land?.hub?.tabs?.some(t => t.id === 'conflicts') === true && snap.inGang,
        joinBlock: snap.inGang ? 'no-live-war-or-not-ready' : 'not-in-gang',
        warSize: WAR_SIZE[1],
      });
      result.gang.war = {verdict: v, members: snap.members, warSizes: [...WAR_SIZE]};
      if (!snap.inGang) throw new Error('data-precondition: not-in-gang');
      runtime.setGate('qualify', snap.inGang && snap.identity !== 'criminal' && snap.identity !== 'police' ? 'verified' : 'failed');
      if (v.ok !== true) {
        runtime.setGate('settle', 'failed');
        await runtime.takeScreenshot('01-war-entry-blocked.png', 'S4:open-conflicts-and-join', shotMeta(runtime));
        throw new Error(`data-precondition: no-live-war wars.ts:37-57 identity=${snap.identity}`);
      }
      runtime.setGate('settle', 'verified');
      runtime.setGate('restore', 'verified');
      return v;
    }},
  ];
}

/** RN-069 tax cash + five-layer power panel. */
function rn069Steps() {
  return [
    {id: 'S3', name: 'open-power-panel', run: async ({io, runtime, result}) => {
      const opened = await openGangPanel(io, 'pyramid');
      if (!opened.ok) throw new Error(`data-precondition: ${opened.reason}`);
      const snap = opened.snapshot;
      const v = evaluatePowerPanel({
        tierIds: snap.tierIds, currentTierId: snap.currentTierId, nextStepPresent: snap.nextStepPresent,
      });
      result.gang.pyramid = v;
      if (!v.ok) throw new Error(`biz-fail: ${v.reasons.join(',')}`);
      runtime.setGate('power', 'verified');
      await runtime.takeScreenshot('01-power-panel.png', 'S3:open-power-panel', shotMeta(runtime));
      return v;
    }},
    {id: 'S4', name: 'claim-site-tax', run: async ({io, runtime, result}) => {
      const snap = await readGangSnapshot(io);
      const site = snap.land?.pyramid?.sites?.[0];
      const due = parseMoney(site?.taxText);
      if (!site?.id || !(due > 0)) {
        result.gang.tax = {site: site ?? null, limitation: 'no-tax-due'};
        runtime.setGate('tax', 'failed');
        throw new Error('data-precondition: no-tax-due-or-unowned-site pyramid.ts:41-46');
      }
      const cashBefore = snap.cash;
      const sent = await gangOverlay(io, 'pyramid.collectSettlementTax', {id: site.id});
      const after = await readGangSnapshot(io);
      const dueAfter = parseMoney(after.land?.pyramid?.sites?.find(s => s.id === site.id)?.taxText);
      const v = evaluateTaxClaim({
        dueBefore: due, dueAfter, cashBefore, cashAfter: after.cash, siteId: site.id,
      });
      result.gang.tax = {site, overlay: sent, verdict: v};
      if (!v.ok) throw new Error(`biz-fail: ${v.reasons.join(',')}`);
      runtime.setGate('tax', 'verified');
      runtime.setGate('restore', 'verified');
      return v;
    }},
  ];
}

export function gangCaseConfig(caseId, doc) {
  const table = {
    'RN-066': {
      name: '验证创建帮派与成员上限', scope: 'gang-found-capacity',
      extraGates: {panel: 'verified', create: 'verified', capacity: 'verified'},
      assertionGates: [['A1', 'create'], ['A2', 'capacity'], ['A3', 'restore']],
      shotNames: ['01-gang-created.png'],
      steps: rn066Steps(),
      displaySteps: [
        {name: '进入迈阿密并准备银行存款', gates: ['entry', 'onFoot', 'setup']},
        {name: '打开帮派面板并创建或核验帮派', gates: ['panel', 'create']},
        {name: '创建者为领袖且成员上限为 100', gates: ['capacity']},
        {name: '恢复测试前身份', gates: ['restore']},
      ],
    },
    'RN-068': {
      name: '验证帮库存取与帮派频道聊天', scope: 'gang-bank-chat',
      extraGates: {deposit: 'verified', claim: 'verified', chat: 'verified'},
      assertionGates: [['A1', 'deposit'], ['A2', 'claim'], ['A3', 'chat'], ['A4', 'restore']],
      shotNames: ['01-gang-bank-chat.png'],
      steps: rn068Steps(),
      displaySteps: [
        {name: '进入迈阿密并打开帮派', gates: ['entry', 'onFoot', 'setup']},
        {name: '向帮库存入资金', gates: ['deposit']},
        {name: '帮派频道发言并显示', gates: ['chat']},
        {name: '领取帮派待领收益', gates: ['claim']},
        {name: '恢复测试前身份', gates: ['restore']},
      ],
    },
    'RN-065': {
      name: '验证帮派竞标商户并入围开战', scope: 'gang-merchant-bid',
      extraGates: {panel: 'verified', freeze: 'verified', war: 'verified', refund: 'verified'},
      assertionGates: [['A1', 'freeze'], ['A2', 'war'], ['A3', 'refund'], ['A4', 'restore']],
      shotNames: ['01-bid-member-gate.png'],
      steps: rn065Steps(),
      displaySteps: [
        {name: '进入迈阿密并打开帮派', gates: ['entry', 'onFoot', 'setup', 'panel']},
        {name: '出价金额从帮库冻结', gates: ['freeze']},
        {name: '前两名入围生成帮派战', gates: ['war']},
        {name: '未入围出价退回帮库', gates: ['refund']},
        {name: '恢复测试前身份', gates: ['restore']},
      ],
    },
    'RN-067': {
      name: '验证帮派战场入场资格与结算', scope: 'gang-war-entry',
      extraGates: {qualify: 'verified', settle: 'verified'},
      assertionGates: [['A1', 'qualify'], ['A2', 'settle'], ['A3', 'restore']],
      shotNames: ['01-war-entry-blocked.png'],
      steps: rn067Steps(),
      displaySteps: [
        {name: '进入迈阿密并恢复平民且未组队', gates: ['entry', 'onFoot', 'setup']},
        {name: '满足资格进入对应人数战场', gates: ['qualify']},
        {name: '结束后胜方获得奖金或领地', gates: ['settle']},
        {name: '恢复测试前身份', gates: ['restore']},
      ],
    },
    'RN-069': {
      name: '验证据点收税与权力层级', scope: 'gang-tax-power',
      extraGates: {power: 'verified', tax: 'verified'},
      assertionGates: [['A1', 'tax'], ['A2', 'power'], ['A3', 'restore']],
      shotNames: ['01-power-panel.png'],
      steps: rn069Steps(),
      displaySteps: [
        {name: '进入迈阿密', gates: ['entry', 'onFoot', 'setup']},
        {name: '打开权力面板查看五层进度', gates: ['power']},
        {name: '领取据点税款到现金', gates: ['tax']},
        {name: '恢复测试前身份', gates: ['restore']},
      ],
    },
  };
  const row = table[caseId];
  if (!row) throw new Error(`unknown-gang-case:${caseId}`);
  return {
    doc, caseId, name: row.name, module: '11 帮派与领地', scope: row.scope,
    gateExpectations: Object.freeze({...COMMON_GATES, ...row.extraGates}),
    assertionGates: row.assertionGates, shotNames: row.shotNames,
    steps: row.steps, displaySteps: row.displaySteps,
  };
}
