import {test} from 'node:test';
import assert from 'node:assert/strict';
import {RESET_LENNY_MODE, evaluateLennyResetVerdict, resetLennyViaAdmin, verifyLennyResetReadback} from './reset-lenny.mjs';

test('RESET_LENNY_MODE matches the admin enum', () => {
  assert.equal(RESET_LENNY_MODE, 'ADMIN_GM_GUIDE_MODE_RESET_LENNY');
});

test('evaluateLennyResetVerdict gates on ACK and readback, preserving oracle-invalid', () => {
  const ackOk = {ok:true};
  const rbOk = {ok:true, status:'verified'};
  assert.equal(evaluateLennyResetVerdict({ackEval:ackOk, readbackEval:rbOk}).ok, true);
  assert.equal(evaluateLennyResetVerdict({ackEval:{ok:false}, readbackEval:rbOk}).ok, false);
  const oracle = evaluateLennyResetVerdict({ackEval:ackOk, readbackEval:{ok:false, status:'oracle-invalid'}});
  assert.equal(oracle.ok, false);
  assert.equal(oracle.status, 'oracle-invalid');
});

test('resetLennyViaAdmin performs one write and verifies ACK with realm/epoch', async () => {
  const calls = [];
  const account = {openid:'op-1'};
  const admin = {
    locatePlayer: async (openid, {realmId, cycleEpoch}) => {
      calls.push(`locate:${realmId}:${cycleEpoch}`);
      return {ok:true, data:{seated:false, accountMatches:true, scene:null}};
    },
    guideReset: async (openid, opts) => {
      calls.push(`reset:${opts.mode}:${opts.realmId}:${opts.cycleEpoch}`);
      return {ok:true, status:200, code:0, data:{prisonReset:false, accountUpdated:true,
        evictedFromScene:false, realmId:'5', cycleEpoch:6}};
    },
  };
  const out = await resetLennyViaAdmin({admin, account, realmId:'5', cycleEpoch:6});
  assert.equal(out.ok, true);
  assert.equal(out.evidence.ack.accountUpdated, true);
  assert.equal(out.evidence.ack.prisonReset, false);
  assert.deepEqual(calls, [
    'locate:5:6', 'reset:ADMIN_GM_GUIDE_MODE_RESET_LENNY:5:6', 'locate:5:6',
  ]);
  // write must be exactly once
  assert.equal(calls.filter(c => c.startsWith('reset:')).length, 1);
});

test('resetLennyViaAdmin fails closed on wrong ACK / bad args / seat mismatch', async () => {
  const account = {openid:'op-1'};
  const seat = async () => ({ok:true, data:{seated:false, accountMatches:true, scene:null}});
  const base = {locatePlayer:seat, guideReset:async()=>({ok:true, data:{prisonReset:false, accountUpdated:true, realmId:'5', cycleEpoch:6}})};
  assert.equal((await resetLennyViaAdmin({admin:base, account, realmId:'5', cycleEpoch:6})).ok, true);
  // prisonReset=true is the wrong mode
  assert.equal((await resetLennyViaAdmin({admin:{...base, guideReset:async()=>({ok:true, data:{prisonReset:true, accountUpdated:true, realmId:'5', cycleEpoch:6}})}, account, realmId:'5', cycleEpoch:6})).ok, false);
  // accountUpdated=false fails
  assert.equal((await resetLennyViaAdmin({admin:{...base, guideReset:async()=>({ok:true, data:{prisonReset:false, accountUpdated:false, realmId:'5', cycleEpoch:6}})}, account, realmId:'5', cycleEpoch:6})).ok, false);
  // epoch mismatch fails
  assert.equal((await resetLennyViaAdmin({admin:base, account, realmId:'5', cycleEpoch:5})).ok, false);
  // seat account mismatch fails
  assert.equal((await resetLennyViaAdmin({admin:{...base, locatePlayer:async()=>({ok:true, data:{seated:false, accountMatches:false}})}, account, realmId:'5', cycleEpoch:6})).ok, false);
  assert.equal((await resetLennyViaAdmin({admin:base, account:null, realmId:'5', cycleEpoch:6})).ok, false);
  assert.equal((await resetLennyViaAdmin({admin:base, account, realmId:'5', cycleEpoch:0})).ok, false);
});

test('verifyLennyResetReadback maps QA guide into the combined verdict', () => {
  const resetResult = {ok:true, ackEval:{ok:true}, evidence:{seatAfter:{seated:true, accountMatches:true, scene:'tavern'}}};
  const cleared = verifyLennyResetReadback({resetResult, qaStatus:{ok:true, guide:{done:['prison_talk']}}});
  assert.equal(cleared.ok, true);
  assert.equal(cleared.status, 'verified');
  const notCleared = verifyLennyResetReadback({resetResult, qaStatus:{ok:true, guide:{done:['lenny_talk']}}});
  assert.equal(notCleared.ok, false);
  const noOracle = verifyLennyResetReadback({resetResult, qaStatus:{ok:true, guide:null}});
  assert.equal(noOracle.status, 'oracle-invalid');
});
