/**
 * Read-only projection of the GM/debug dock from a native UI hierarchy.
 * Layer: flows; consumes a `tree` captured by the device layer and emits a
 * sanitized observation for specs. I/O: pure in-memory filtering, no device
 * touch and no game or UI mutation. Raw on-screen labels stay private; only
 * counts, boxes and an XYZ coordinate explicitly tied to the dock are exposed.
 */
import {boxesClose} from '../device/native-ui.mjs';

const names={
  mini:/^(?:展开调试条|展开调试悬浮条|expand debug (?:bar|dock))$/i,
  gm:/^gm$/i,
  broker:/^(?:烙印经纪人|烙印經紀人|the broker|tattoo broker|brand broker|kolschik)$/i,
  coords:/^(?:xyz|坐标|coordinates)$/i,
};
// True when any of a node's text values fully matches `rx` (exact label gate).
const exact=(node,rx)=>node.values.some(x=>rx.test(x));
// Gate for a tappable debug control: an enabled, clickable Button with a box.
const actionable=n=>n.kind==='android.widget.Button' && n.enabled && n.clickable && n.box;
const number='[+-]?(?:\\d{1,5}(?:\\.\\d{1,3})?|\\.\\d{1,3})';
const triple=new RegExp(`^\\s*(?:XYZ\\s*[:=]?\\s*)?(${number})\\s*[,，]\\s*(${number})\\s*[,，]\\s*(${number})\\s*$`,'i');

// Raw labels remain in memory. Only a coordinate explicitly linked to XYZ
// or a same-parent XYZ label is projected into evidence.
/**
 * Project a native `tree` into dock evidence: broker visibility, counts and
 * the single box of the debug/gm controls when unambiguous. A coordinate is
 * exposed only if its text starts with XYZ or sits near/sibling to an XYZ
 * label; duplicates collapse by value and a non-unique coordinate becomes
 * null. Returns {status:'tree-unavailable'} for no tree, else an `observed`
 * report where ambiguous controls yield a null box. Pure, no side effects.
 */
export function projectGmDock(tree) {
  if(!tree)return {status:'tree-unavailable'};
  const nodes=tree.nodes;
  const mini=nodes.filter(n=>actionable(n)&&exact(n,names.mini));
  const gm=nodes.filter(n=>actionable(n)&&exact(n,names.gm));
  const label=nodes.filter(n=>n.box&&exact(n,names.coords));
  const matches=[];
  for(const n of nodes) for(const text of n.values) {
    const m=triple.exec(text);
    if(!m || !n.box) continue;
    const direct=/^\s*XYZ/i.test(text);
    const nearby=label.some(a=>a.index===n.parent || a.parent===n.index ||
      (a.parent!==undefined && a.parent===n.parent) || boxesClose(a.box,n.box,3));
    if(!direct&&!nearby)continue;
    const xyz=m.slice(1).map(Number);
    if(xyz.every(Number.isFinite))matches.push({xyz,box:n.box});
  }
  const unique=[...new Map(matches.map(x=>[x.xyz.join(','),x])).values()];
  return {status:'observed',rotation:tree.rotation,appNodes:nodes.length,
    brokerVisible:nodes.some(n=>exact(n,names.broker)),miniCount:mini.length,gmCount:gm.length,
    miniBox:mini.length===1?mini[0].box:null,coordinateCount:unique.length,
    coordinate:unique.length===1?unique[0]:null};
}
