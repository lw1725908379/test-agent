/**
 * Offline unit test for verdict-receipt.mjs. Verifies that receipt preparation
 * requires a verified identity and only propagates a safe status, using a
 * scripted fake shell with no device or product I/O.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareVerdictReceipt} from './verdict-receipt.mjs';

test('receipt helper requires verified identity and propagates only safe status',async()=>{
  let calls=0;
  const app={assertBound:async()=>{},page:{evaluate:async()=>{
    calls++;
    if(calls===1)return {current:'test',origin:'https://rn-test.zaohua.top'};
    if(calls===2)return {status:'verified'};
    return 'prepared';
  }}};
  assert.deepEqual(await prepareVerdictReceipt(app,{openid:'expected'}),{status:'prepared'});
  calls=0;
  app.page.evaluate=async()=>{calls++;return calls===1?{current:'test',origin:'https://rn-test.zaohua.top'}:{status:'mismatch'};};
  await assert.rejects(prepareVerdictReceipt(app,{openid:'expected'}),/account unverified/);
  assert.equal(calls,2);
});
