/**
 * Offline unit tests for language-walkthrough.mjs. Verifies ordered switching,
 * fail-closed validation and guaranteed restore/close against an in-memory
 * fake provider. No device, UI or product I/O; titles carry verification intent.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {languages,runLanguageWalkthrough} from './language-walkthrough.mjs';

/**
 * Build a fake walkthrough provider with an in-memory selected language and
 * increasing sample clock. Options inject a select failure, an unverified
 * screenshot, a stale (non-incrementing) sample and the initial language.
 * Exposes `selected` and `closed` for ordering/cleanup assertions.
 */
function fake({failAt=null,unverifiedImage=false,stale=false,initial='en'}={}) {
  let seq=0,lang=initial,closed=false;const selected=[];
  return {selected,get closed(){return closed},async open(){},async close(){closed=true},
    async read(){if(!stale)seq++;return {environment:'test',accountBinding:'verified',sceneBinding:'verified',
      connectionId:'fixture-session',sceneId:'fixture-scene',seq,sampleAtMs:seq*100,
      freshness:'verified',options:[...languages],selected:lang,htmlLang:lang==='zh'?'zh-CN':lang,textLength:40,missingCount:0}},
    async select(value){selected.push(value);if(value===failAt)throw new Error('fixture-failure');lang=value;return {inputDelivered:true,released:true}},
    async capture(){return {redactionVerified:!unverifiedImage,sameFrameVerified:true}}};
}
test('records four real-provider transitions in order and restores the original',async()=>{
  const provider=fake(),records=[];
  const result=await runLanguageWalkthrough({provider,record:async e=>records.push(e)});
  assert.deepEqual(result.switched,languages);assert.equal(result.coverage,4);
  assert.equal(result.verdict,'recorded-only');assert.equal(result.restored,true);
  assert.deepEqual(provider.selected,['zh','en','th','id','en']);assert.equal(provider.closed,true);
  assert.equal(records.filter(x=>x.stage==='language').length,4);
});
test('no provider, stale sample or missing redaction can be a pass',async()=>{
  await assert.rejects(()=>runLanguageWalkthrough({provider:null,record:async()=>{}}),/language-provider-unavailable/);
  await assert.rejects(()=>runLanguageWalkthrough({provider:fake({stale:true}),record:async()=>{}}),
    e=>e instanceof AggregateError && e.message.includes('language-restore-unverified') &&
      e.errors.some(x=>x.message.includes('language-sample-stale')));
  await assert.rejects(()=>runLanguageWalkthrough({provider:fake({unverifiedImage:true}),record:async()=>{}}),/language-screenshot-unverified/);
});
test('attempts restoration on a failed intermediate action',async()=>{
  const provider=fake({failAt:'th'});
  await assert.rejects(()=>runLanguageWalkthrough({provider,record:async()=>{}}),/fixture-failure/);
  assert.deepEqual(provider.selected,['zh','en','th']);assert.equal(provider.closed,true);
});
test('a rejected input after a state change still restores the actual language',async()=>{
  const provider=fake(),select=provider.select;
  provider.select=async value=>{const receipt=await select(value);if(value==='th')throw new Error('after-change');return receipt};
  await assert.rejects(()=>runLanguageWalkthrough({provider,record:async()=>{}}),/after-change/);
  assert.deepEqual(provider.selected,['zh','en','th','en']);assert.equal(provider.closed,true);
});
test('when the first language is already selected, prepare a different language before counting it',async()=>{
  const provider=fake({initial:'zh'}),records=[];
  const result=await runLanguageWalkthrough({provider,record:async e=>records.push(e)});
  assert.deepEqual(provider.selected,['en','zh','en','th','id','zh']);
  assert.deepEqual(result.switched,languages);assert.equal(result.coverage,4);assert.equal(result.restored,true);
  assert.equal(records.filter(x=>x.stage==='prepared').length,1);
});
test('a partial open failure still attempts to close the settings UI',async()=>{
  const provider=fake();provider.open=async()=>{throw new Error('partial-open')};
  await assert.rejects(()=>runLanguageWalkthrough({provider,record:async()=>{}}),/partial-open/);
  assert.equal(provider.closed,true);
});
test('a missing language option cannot be counted as a successful walkthrough',async()=>{
  const provider=fake(),read=provider.read;
  provider.read=async()=>({...await read(),options:['zh','en','th']});
  await assert.rejects(()=>runLanguageWalkthrough({provider,record:async()=>{}}),/language-sample-incomplete/);
  assert.equal(provider.selected.length,0);assert.equal(provider.closed,true);
});
