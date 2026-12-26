/**
 * Offline tests for check-framework.mjs: build a throwaway tools/specs tree and
 * run the checker as a child process so real android/specs is never touched.
 * Layer: framework test invoked by `npm run test:framework`; no device, network
 * or credential use. The temp directory is removed in finally.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const checker=fileURLToPath(new URL('./check-framework.mjs',import.meta.url));
test('framework check discovers paired contracts and rejects missing or malformed contracts',async()=>{
 // Isolate the checker: a throwaway tools/specs tree keeps real android/specs untouched.
 const root=await mkdtemp(path.join(tmpdir(),'android-framework-check-'));
 try{
  await mkdir(path.join(root,'tools'));await mkdir(path.join(root,'specs'));
  await copyFile(checker,path.join(root,'tools','check-framework.mjs'));
  const run=()=>spawnSync(process.execPath,[path.join(root,'tools','check-framework.mjs')],{encoding:'utf8'});
  await writeFile(path.join(root,'specs','ROW-001.spec.mjs'),'');
  assert.notEqual(run().status,0);
  const contract={schemaVersion:1,caseId:'ROW-001',spec:'ROW-001.spec.mjs',sourceSpec:'test/specs/ROW-001.spec.mjs',expected:['one'],assertions:[{id:'A1'}]};
  await writeFile(path.join(root,'specs','ROW-001.assert.json'),JSON.stringify(contract));
  assert.equal(run().status,0);
  contract.assertions.push({id:'A1'});await writeFile(path.join(root,'specs','ROW-001.assert.json'),JSON.stringify(contract));
  assert.notEqual(run().status,0);
 }finally{await rm(root,{recursive:true,force:true})}
});
