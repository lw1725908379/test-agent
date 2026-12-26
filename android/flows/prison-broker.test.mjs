/**
 * Offline unit tests for prison-broker.mjs. Verifies UI-only surface phases,
 * the single-tap-after-fresh-binding contract and fail-closed behavior using
 * sanitized fake native hierarchies and visual samples. No real device or
 * game state is touched; each test title carries the verification intent.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {projectHierarchy} from '../device/native-ui.mjs';
import {openFirstBrokerDialogue, openBrokerDialogueAtReach, readBrokerSurface} from './prison-broker.mjs';

// Sanitized approximation of the V2408A run: same-box text and button,
// then a separate speaker and first line in the lower part of the frame.
const pkg='com.lqoasispteltd.redname.hybrid';
const xml=(buttonCount=1, rotation=1)=>`<hierarchy rotation="${rotation}">
  <node package="${pkg}" text="烙印经纪人" bounds="[1269,474][1623,606]" />
  ${`<node package="${pkg}" class="android.widget.Button" content-desc="交谈 烙印经纪人"
    enabled="true" clickable="true" bounds="[1269,474][1623,606]" />`.repeat(buttonCount)}
  <node package="other.app" class="android.widget.Button" text="The Broker"
    enabled="true" clickable="true" bounds="[1269,474][1623,606]" />
</hierarchy>`;
const frame=(...knownLabels)=>({width:2376,height:1080,captureMs:1700,ocrMs:700,knownLabels});
const rail={tag:'broker-reference',region:'action-rail',x:1302,y:520,w:256,h:35};
const speaker={tag:'broker-label',region:'full',x:217,y:865,w:196,h:38};
const line={tag:'broker-dialogue-line',region:'full',x:186,y:937,w:1244,h:34};

/**
 * Drive readBrokerSurface with queued fake hierarchies and one visual sample.
 * Each call consumes the next tree, so tests can supply a first and second
 * snapshot to exercise the entry-changed recheck; no device is involved.
 */
async function observe(images, ...trees) {
  return readBrokerSurface({}, {readTree:()=>projectHierarchy(trees.shift()),readVisual:()=>images});
}

test('requires matching OCR and a single unchanged actionable App button', async () => {
  assert.equal((await observe(frame(rail), xml(), xml())).phase, 'entry-ready');
  assert.equal((await observe(frame(rail), xml(0))).phase, 'not-observed');
  assert.equal((await observe(frame(rail), xml(2))).phase, 'ambiguous-entry');
  assert.equal((await observe(frame({...rail,x:1500}), xml())).phase, 'image-entry-unconfirmed');
  assert.equal((await observe(frame(rail), xml(), xml(1,3))).phase, 'entry-changed');
});

test('visible first dialogue requires the lower speaker and first line, not an entry or a wheel', async () => {
  const shown=await observe(frame(speaker,line),xml(0));
  assert.equal(shown.phase,'first-dialogue-visible');
  assert.equal(shown.firstReply.phase,'not-observed');
  assert.equal((await observe(frame(speaker),xml(0))).phase,'not-observed');
  assert.equal((await observe(frame(speaker,{...line,y:200}),xml(0))).phase,'not-observed');
  const replyTree=xml(0).replace('</hierarchy>',`<node package="${pkg}" class="android.widget.Button"
    text="行吧……" enabled="true" clickable="true" bounds="[1940,840][2200,905]" /></hierarchy>`);
  const replyOcr={tag:'broker-first-reply',region:'full',x:1960,y:855,w:110,h:30};
  assert.equal((await observe(frame(speaker,line),replyTree)).firstReply.phase,'tree-only');
  assert.equal((await observe(frame(speaker,line,replyOcr),replyTree)).firstReply.phase,'tree-and-image');
});

test('one tap after fresh ownership recheck; prior dialogue or lost connection cannot tap', async () => {
  const inputs=[], events=[];
  const device={verify:async()=>{},run:async args=>inputs.push(args)};
  const state={locId:'prison',downstream:true,guideDone:[],kol:0,spit:0,escaped:0};
  const session={environment:'test',deviceAccountAssociation:'verified',sceneOwnership:'verified',
    connectionId:'current',sceneInstance:'prison-instance',state,reach:{tattooist:'reachable'}};
  const ready=await observe(frame(rail),xml(),xml());
  const open=await observe(frame(speaker,line),xml(0));
  const call=options=>openFirstBrokerDialogue({device,readCurrentSession:async()=>session,
    record:async x=>events.push(x),...options});
  assert.deepEqual(await call({readSurface:async()=>open}),{status:'already-open',touchRequests:0});
  let reads=0;
  await assert.rejects(call({readSurface:async()=>ready,readCurrentSession:async()=>
    ++reads===1 ? session : {...session,connectionId:'another'}}),/oracle-invalid/);
  await assert.rejects(call({readSurface:async()=>ready,readCurrentSession:async()=>({...session,
    deviceAccountAssociation:'unverified'})}),/oracle-invalid/);
  await assert.rejects(call({readSurface:async()=>ready,readCurrentSession:async()=>({...session,
    reach:{tattooist:'missing'}})}),/oracle-invalid/);
  assert.equal(inputs.length,0);
  const screens=[ready,open];
  assert.deepEqual(await call({readSurface:async()=>screens.shift()}),{status:'opened',touchRequests:1});
  assert.deepEqual(inputs,[['shell','input','touchscreen','tap','1446','540']]);
  assert.equal(events.filter(e=>e.stage==='broker-tap-requested').length,1);
});

test('dialogue attempt requires live reachable broker and unchanged scene, then taps one verified entry',async()=>{
  const inputs=[],events=[],device={verify:async()=>{},run:async args=>inputs.push(args)};
  const target={environment:'test',deviceAccountAssociation:'verified',sceneOwnership:'verified',
    connectionId:'connection-1',sceneInstance:'scene-1',targetId:'tattooist',reach:'reachable'};
  const ready=await observe(frame(rail),xml(),xml());
  const visible=await observe(frame(speaker,line),xml(0));
  const screens=[ready,visible];
  const result=await openBrokerDialogueAtReach({device,readCurrentTarget:async()=>target,
    readSurface:async()=>screens.shift(),record:async e=>events.push(e)});
  assert.deepEqual(result,{status:'opened',touchRequests:1});
  assert.equal(inputs.length,1);
  assert.equal(events.filter(e=>e.stage==='broker-tap-requested').length,1);
  const before=inputs.length;
  await assert.rejects(openBrokerDialogueAtReach({device,readCurrentTarget:async()=>({...target,reach:'blocked'}),
    readSurface:async()=>ready,record:async()=>{}}),/live broker reach unavailable/);
  assert.equal(inputs.length,before);
});
