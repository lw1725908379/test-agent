/**
 * Offline reproduction of the SolidGrid.supportY call signature used by
 * test/flows/open-spot.mjs, built on a local bundle of the product grid. Never
 * loads a game session and never writes to the PC or product checkout; the only
 * write is result.json under android/.reports/runs (exclusive create, so reruns
 * on the same dir fail). Invoked manually with that bundle already present.
 * exitCode=1 when the reproduction does not match the expected values.
 */
import {createRequire} from 'node:module';
import {writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';

const root=resolve('android/.reports/runs/pc-open-spot-arity-20261217');
const {SolidGrid,solid}=createRequire(import.meta.url)(resolve(root,'geom.cjs'));
const grid=new SolidGrid(100,100);
// Flat ground for the repro: feet at y=0, matching the PC call's ground argument.
grid.groundAt=()=>0;
const overhead=solid('prop',4,4,6,6,4,'#fff');
overhead.y0=3;
grid.add(overhead);
const x=5,z=5,ground=grid.groundAt(x,z);
const standingBlocked=grid.circleBlocked(x,z,0.35);
// Exact expression in test/flows/open-spot.mjs. Omitted parameters are not defaults.
const asPc=grid.supportY(x,z,ground);
// Deliberately wide vertical probe demonstrates what the real signature can see;
// this is not asserted to be the final correct roof-detection algorithm.
const wideProbe=grid.supportY(x,z,0.35,ground,5);
const result={mode:'offline-synthetic-product-grid',source:'test/flows/open-spot.mjs:118',
  signature:'SolidGrid.supportY(x,z,r,feetY,step,...)',standingBlocked,
  pcCall:{argCount:3,ground,support:asPc,roofed:Number.isFinite(asPc)&&asPc>ground+0.5},
  wideProbe:{argCount:5,support:wideProbe,roofed:Number.isFinite(wideProbe)&&wideProbe>ground+0.5},
  verified:standingBlocked===false && asPc===0 && wideProbe===4};
await writeFile(resolve(root,'result.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(result));
if(!result.verified) process.exitCode=1;
