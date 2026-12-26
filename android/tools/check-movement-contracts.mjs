/**
 * Verify that Android movement contracts (ROW-043..046) mirror the read-only
 * PC assertions: source identity, expected values, per-assertion fields and
 * spec line locations. Layer: offline consistency check; reads four spec/contract
 * pairs, never runs PC tests and writes nothing. Throws on the first mismatch,
 * giving a non-zero exit.
 */
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
// Read a repo-relative JSON contract, tolerating a UTF-8 BOM; throws on missing/invalid JSON.
const read=async p=>JSON.parse((await readFile(path.join(root,p),'utf8')).replace(/^\uFEFF/,''));
for(const id of ['ROW-043','ROW-044','ROW-045','ROW-046']) {
  const mobile=await read(`android/specs/${id}.assert.json`);
  const pc=await read(`test/specs/${id}.assert.json`);
  const lines=(await readFile(path.join(root,`android/specs/${id}.spec.mjs`),'utf8')).split(/\r?\n/);
  if(mobile.sourceSpec!==`test/specs/${id}.spec.mjs` || mobile.sourceContract!==`test/specs/${id}.assert.json` ||
      mobile.caseSource!==pc.caseSource || JSON.stringify(mobile.expected)!==JSON.stringify(pc.expected) ||
      mobile.assertions.length!==pc.assertions.length) throw Error(`${id}: contract source mismatch`);
  for(let i=0;i<pc.assertions.length;i++) {
    const a=mobile.assertions[i],b=pc.assertions[i];
    for(const key of ['id','expectedIndex','kind','oracle','op','value'])
      if(JSON.stringify(a[key])!==JSON.stringify(b[key])) throw Error(`${id}: ${b.id} ${key} mismatch`);
    const loc=new RegExp(`^${id}\\.spec\\.mjs:(\\d+)$`).exec(a.specLocation??'');
    const line=loc && lines[Number(loc[1])-1];
    if(!line || !line.includes(`// ${a.id}`) || !line.includes('expect('))
      throw Error(`${id}: ${a.id} spec location mismatch`);
  }
}
console.log('Four Android movement contracts match PC assertion IDs, kinds, oracles, thresholds and spec locations.');
