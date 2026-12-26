/**
 * Offline unit tests for story-state.mjs. Verifies fail-closed validation of
 * live story snapshots and the prison transition/guide predicates against
 * in-memory state objects. No device, shell or product I/O; each test title is
 * the verification intent.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPrisonGuide, checkPrisonTransition, isPrisonStart, validateStoryState } from './story-state.mjs';

const start={locId:'prison',downstream:true,guideDone:[],kol:0,spit:0,escaped:0};

test('missing or disconnected authority is oracle-invalid, never an empty start', () => {
  assert.equal(isPrisonStart(start), true);
  assert.equal(isPrisonStart({...start, kol:1}), false);
  for (const partial of [{...start, spit:null}, {...start, downstream:false}, {...start, guideDone:null}, {...start, escaped:NaN}]) {
    assert.throws(() => validateStoryState(partial), /oracle-invalid/);
  }
});

test('PC progression rejects historical talk, an unchanged nonzero tray count, and no second reply', () => {
  const talked={...start,kol:1,guideDone:['prison_talk']};
  const kicked={...talked,spit:1,guideDone:[...talked.guideDone,'prison_spit']};
  const replied={...kicked,kol:2};
  assert.equal(checkPrisonTransition('talk',start,talked).satisfied,true);
  assert.equal(checkPrisonTransition('talk',talked,talked).satisfied,false);
  assert.equal(checkPrisonTransition('tray-hold',talked,kicked).satisfied,true);
  assert.equal(checkPrisonTransition('tray-hold',kicked,kicked).satisfied,false);
  assert.equal(checkPrisonTransition('reply',talked,replied).satisfied,false);
  assert.equal(checkPrisonTransition('reply',kicked,replied).satisfied,true);
  assert.deepEqual(checkPrisonGuide(replied),{A1:true,A4:true});
});

test('escape, arrival, and the delayed guide update are distinct checks', () => {
  const before={...start,kol:2,spit:1};
  const escaped={...before,escaped:1};
  const arrived={...escaped,locId:'motel'};
  const done={...arrived,guideDone:['prison_escape']};
  assert.deepEqual(checkPrisonTransition('boat-and-motel',before,escaped).hard,{A5:true,A6:false,A7:false});
  assert.equal(checkPrisonTransition('boat-and-motel',before,arrived).satisfied,false);
  assert.equal(checkPrisonTransition('boat-and-motel',before,done).satisfied,true);
  assert.equal(checkPrisonTransition('boat-and-motel',done,done).satisfied,false);
  assert.throws(()=>checkPrisonTransition('boat-and-motel',before,{...done,guideDone:null}),/oracle-invalid/);
});
