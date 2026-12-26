/**
 * Offline structural checks for Android case contracts: every ROW/RN spec must
 * have a paired, well-formed assertion contract and vice versa. Layer:
 * framework gate invoked by `npm run check:framework` from the repo root; no
 * device or network access, no writes. Reads android/specs only, collects all
 * problems and sets exitCode=1 when any are found.
 */
import {readdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const android=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const specDir=path.join(android,'specs');
const names=await readdir(specDir), specs=names.filter(x=>/^(?:ROW|RN)-[\d-]+\.spec\.mjs$/.test(x)).sort();
const contracts=names.filter(x=>/^(?:ROW|RN)-[\d-]+\.assert\.json$/.test(x)).sort();
const errors=[];
// G0 applies to RN-041 before changing its existing spec or shared flow.
function validateRn041Research(c){
 const r=c.research;
 if(!r||typeof r!=='object'||Array.isArray(r)){errors.push('RN-041: missing pre-development research card');return}
 if(!Array.isArray(r.experienceRefs)||!r.experienceRefs.length||r.experienceRefs.some(x=>typeof x!=='string'||!/^docs\/redname-workflow\/经验与迭代\.md:\d+(?:-\d+)?$/.test(x)))
  errors.push('RN-041: invalid research.experienceRefs');
 if(!Array.isArray(r.productSources)||r.productSources.length<2||r.productSources.some(x=>typeof x!=='string'||!/^game\/src\/[^\s:]+:\d+(?:-\d+)?$/.test(x)))
  errors.push('RN-041: invalid research.productSources');
 if(typeof r.pcSpec!=='string'||!/^test\/specs\/ROW-[\d-]+\.spec\.mjs:\d+(?:-\d+)?$/.test(r.pcSpec))
  errors.push('RN-041: invalid research.pcSpec');
 for(const key of ['oracle','actionChannel','fallbackPolicy'])
  if(typeof r[key]!=='string'||!r[key].trim())errors.push(`RN-041: research.${key} missing`);
 if(r.primaryChannel!=='qa-or-product-state')errors.push('RN-041: invalid research.primaryChannel');
 if(!Array.isArray(r.knownPitfalls)||!r.knownPitfalls.length)errors.push('RN-041: research.knownPitfalls missing');
 const practices=Array.isArray(r.pcPractices)?r.pcPractices:[];
 if(practices.length<2||practices.some(p=>!p||typeof p.source!=='string'||!/^(test|packages|tools|case-packs)\/[^\s:]+:\d+(?:-\d+)?$/.test(p.source)||typeof p.adopted!=='string'||!p.adopted.trim()))
  errors.push('RN-041: research.pcPractices needs two PC source citations and adopted practices');
}
if(!specs.length)errors.push('no Android specs discovered');
for(const spec of specs){
 const id=spec.slice(0,-'.spec.mjs'.length), contract=id+'.assert.json';
 if(!contracts.includes(contract)){errors.push(`${id}: missing assertion contract`);continue}
 let c;try{c=JSON.parse((await readFile(path.join(specDir,contract),'utf8')).replace(/^\uFEFF/,''))}catch{errors.push(`${id}: invalid assertion JSON`);continue}
 if(id==='RN-041')validateRn041Research(c);
 if(c.schemaVersion!==1||c.caseId!==id||c.spec!==spec)errors.push(`${id}: invalid contract identity`);
 if(!Array.isArray(c.expected)||!c.expected.length||!Array.isArray(c.assertions)||!c.assertions.length)errors.push(`${id}: empty expectations or assertions`);
 if(typeof c.sourceSpec!=='string'||!/^test\/specs\/ROW-[\d-]+\.spec\.mjs$/.test(c.sourceSpec))errors.push(`${id}: missing PC source spec`);
 const ids=new Set();for(const a of c.assertions??[]){if(typeof a.id!=='string'||!a.id||ids.has(a.id))errors.push(`${id}: missing or duplicate assertion id`);ids.add(a.id)}
}
for(const contract of contracts){const id=contract.slice(0,-'.assert.json'.length);if(!specs.includes(id+'.spec.mjs'))errors.push(`${id}: orphan assertion contract`)}
if(errors.length){for(const e of errors)console.error(e);process.exitCode=1}else console.log(`Android framework structure: ${specs.length} specs and contracts verified (offline).`);


