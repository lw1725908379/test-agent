/**
 * Offline unit tests for gm-dock-observation.mjs. Verifies that only XYZ-linked
 * coordinates are exposed and that ambiguous debug controls yield no box, using
 * synthetic native hierarchy nodes. No device or product I/O; titles carry the
 * verification intent.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {projectGmDock} from './gm-dock-observation.mjs';

const box={x:100,y:50,w:140,h:50};
// Build a fake hierarchy node with a text value and box; `props` overrides
// kind/enabled/clickable/box to model buttons or off-screen labels.
const n=(index,parent,text,props={})=>({index,parent,values:[text,''],box,kind:'android.view.View',
  enabled:true,clickable:false,...props});
const tree=nodes=>({rotation:1,nodes});

test('only XYZ-linked triples are exposed; raw labels remain private',()=>{
  const s=projectGmDock(tree([n(1,0,'烙印经纪人'),n(2,4,'XYZ'),n(3,4,'63.3, 8.4, 18.2'),
    n(4,8,'another-private-label'),n(5,9,'1, 2, 3',{box:{x:500,y:50,w:100,h:50}})]));
  assert.deepEqual(s.coordinate.xyz,[63.3,8.4,18.2]);
  assert.equal(s.coordinateCount,1);
  assert.equal(s.brokerVisible,true);
  assert.equal(JSON.stringify(s).includes('another-private-label'),false);
});

test('multiple actionable debug controls remain ambiguous',()=>{
  const p={kind:'android.widget.Button',enabled:true,clickable:true};
  const s=projectGmDock(tree([n(1,0,'展开调试条',p),n(2,0,'展开调试条',p)]));
  assert.equal(s.miniCount,2);
  assert.equal(s.miniBox,null);
});
