/**
 * Offline tests for guardPopup's state machine using a scripted locator mock:
 * no device or shell. Layer: node:test suite. The single test title states the
 * verified behaviour; the mock only emulates panel count and button readiness.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {guardPopup} from './popup-guard.mjs';

test('polls repeatedly, clicks once per appearance and refuses ambiguous targets',async()=>{
  let panels=0, actions=1, clicks=0;
  const action={count:async()=>actions,isVisible:async()=>true,isEnabled:async()=>true,click:async()=>{clicks++;}};
  const app={page:{locator:()=>({count:async()=>panels,getByRole:()=>action})}};
  const seen={};
  const poll=()=>guardPopup(app,async()=>{},seen);
  assert.equal(await poll(),'waiting');
  panels=1; actions=2;
  assert.equal(await poll(),'target-unavailable');
  actions=1;
  await assert.rejects(guardPopup(app,async()=>{throw Error('identity');},seen),/identity/);
  assert.equal(clicks,0);
  assert.equal(await poll(),'clicked');
  assert.equal(await poll(),'awaiting-dismissal');
  panels=0; await poll(); panels=1;
  assert.equal(await poll(),'clicked');
  assert.equal(clicks,2);
});
