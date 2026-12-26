/**
 * Offline coordinator tests (node:test) using a fake EventEmitter child via
 * injected spawnProcess. Cases assert that the runner serializes tasks and
 * rejects arbitrary actions, that a second start fails on the service lease,
 * and that a real result status is preserved while a missing result never
 * becomes successful. Each case uses its own temp root, removed in finally.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createCoordinator} from './coordinator.mjs';
/**
 * Poll `fn` up to 50 times at 10 ms intervals (unit: ms) until it returns truthy;
 * returns nothing on success and throws `timeout` if the condition never holds.
 * Test helper for awaiting async child-exit state updates.
 */
const wait=async fn=>{for(let i=0;i<50;i++){if(fn())return;await new Promise(r=>setTimeout(r,10))}throw Error('timeout')};
test('local runner serializes tasks, rejects arbitrary actions, and preserves actual result',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'android-runner-'));let child;
 try{
  const runner=createCoordinator({androidRoot:root,spawnProcess:()=>{child=new EventEmitter();return child}});await runner.start();
  const second=createCoordinator({androidRoot:root,spawnProcess:()=>new EventEmitter()});await assert.rejects(second.start(),/lease-occupied/);
  assert.throws(()=>runner.submit({platform:'android',action:'preflight-readonly',command:'evil'}),/request-invalid/);
  const run=runner.submit({platform:'android',action:'preflight-readonly'});assert.equal(run.status,'running');
  assert.throws(()=>runner.submit({platform:'android',action:'preflight-readonly'}),/runner-busy/);
  await assert.rejects(runner.close(),/runner-busy/);
  const dir=path.join(root,'.reports','runs',run.runId);await mkdir(dir,{recursive:true});await writeFile(path.join(dir,'result.json'),JSON.stringify({schemaVersion:1,platform:'android',runId:run.runId,status:'env-block',reason:'device-required',cleanup:'passed'}));
  child.emit('exit',2,null);await wait(()=>runner.get(run.runId)?.status!=='running');assert.equal(runner.get(run.runId).status,'env-block');assert.equal(runner.get(run.runId).exitCode,2);await runner.close();
 }finally{await rm(root,{recursive:true,force:true})}
});
test('missing result never becomes successful',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'android-runner-'));let child;
 try{const runner=createCoordinator({androidRoot:root,spawnProcess:()=>{child=new EventEmitter();return child}});await runner.start();const run=runner.submit({platform:'android',action:'preflight-readonly'});child.emit('exit',0,null);await wait(()=>runner.get(run.runId)?.status!=='running');assert.equal(runner.get(run.runId).status,'failed');await runner.close()}finally{await rm(root,{recursive:true,force:true})}
});
