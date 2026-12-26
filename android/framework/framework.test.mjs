/**
 * Offline framework contract tests (node:test). Cases assert that: leases reject
 * a second owner and never delete a replaced lease; run ids are exclusive and
 * events stop after finish; skip/fail/zero-case outcomes never become passed;
 * Android object keys reject traversal and the PC 'runs' namespace; an explicit
 * Android scope needs no PC config; and failed cleanup cannot be reported as a
 * passing run. Each case uses its own temp directory, removed in finally.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,mkdir,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {acquireLease} from './lease.mjs';
import {createRun,classifyOutcome} from './run.mjs';
import {androidArtifactKey} from './artifact-key.mjs';

test('lease rejects another owner and never removes changed lease',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'rn-lease-'));try{const file=path.join(dir,'lease');const a=await acquireLease(file,{runId:'run-a'});await assert.rejects(acquireLease(file,{runId:'run-b'}),/lease-occupied/);await writeFile(file,JSON.stringify({token:'other'}));await assert.rejects(a.release(),/lease-owner-changed/);assert.equal(JSON.parse(await readFile(file)).token,'other')}finally{await rm(dir,{recursive:true,force:true})}
});
test('run IDs are exclusive and result has durable stages',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'rn-run-'));try{const run=await createRun({reportsDir:dir,runId:'run-a',kind:'preflight'});await assert.rejects(createRun({reportsDir:dir,runId:'run-a',kind:'preflight'}),{code:'EEXIST'});await run.event({stage:'identity',status:'verified'});await run.finish({status:'observed',cleanup:'passed'});assert.equal(JSON.parse(await readFile(path.join(run.dir,'result.json'))).status,'observed');assert.match(await readFile(path.join(run.dir,'run.jsonl'),'utf8'),/identity/);await assert.rejects(run.event({stage:'late',status:'ok'}),/run-finished/)}finally{await rm(dir,{recursive:true,force:true})}
});
test('zero tests, skips and failures never become passed',()=>{assert.equal(classifyOutcome({cases:[],exitCode:0}),'failed');assert.equal(classifyOutcome({cases:[{status:'skipped'}],exitCode:0}),'skipped');assert.equal(classifyOutcome({cases:[{status:'passed'},{status:'skipped'}],exitCode:0}),'skipped');assert.equal(classifyOutcome({cases:[{status:'failed'}],exitCode:0}),'failed');assert.equal(classifyOutcome({cases:[{status:'passed'}],exitCode:0}),'passed')});
test('Android object keys reject traversal and PC run namespace',()=>{assert.equal(androidArtifactKey({prefix:'redname/automation',environment:'test',executorId:'personal-pc',runId:'run-1',relativePath:'result.json'}),'redname/automation/android/test/personal-pc/run-1/result.json');for(const p of ['../secret','/absolute','evidence/../../x','a\\b'])assert.throws(()=>androidArtifactKey({prefix:'redname/automation',environment:'test',executorId:'pc',runId:'run-1',relativePath:p}));assert.throws(()=>androidArtifactKey({prefix:'redname/runs',environment:'test',executorId:'pc',runId:'run-1',relativePath:'result.json'}))});
test('explicit Android scope does not require or fabricate PC config',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'rn-account-'));try{const flows=path.join(root,'android','flows');await mkdir(flows,{recursive:true});await mkdir(path.join(root,'.secrets'));await copyFile(new URL('../flows/account.mjs',import.meta.url),path.join(flows,'account.mjs'));await writeFile(path.join(root,'.secrets','android-login.json'),JSON.stringify({user:'mobile',password:'test'}));await writeFile(path.join(root,'.secrets','android-test-session.json'),JSON.stringify({user:'mobile',openid:'id',origin:'https://rn-test.zaohua.top'}));const {readAccountConfig}=await import(pathToFileURL(path.join(flows,'account.mjs')).href);await assert.rejects(readAccountConfig(),{code:'ENOENT'});await assert.rejects(readAccountConfig({scope:'android-exclusive'}),/ownership unconfirmed/);assert.equal((await readAccountConfig({scope:'android-exclusive',exclusiveAccount:true})).openid,'id');await writeFile(path.join(root,'.secrets','android-test-session.json'),JSON.stringify({user:'other',openid:'id',origin:'https://rn-test.zaohua.top'}));await assert.rejects(readAccountConfig({scope:'android-exclusive',exclusiveAccount:true}),/android account config/)}finally{await rm(root,{recursive:true,force:true})}
});

test('failed cleanup cannot be reported as a passing run',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'rn-cleanup-'));try{const run=await createRun({reportsDir:dir,runId:'cleanup-run',kind:'preflight'});await assert.rejects(run.finish({status:'passed',cleanup:'failed'}),/run-cleanup-invalid/);const result=await run.finish({status:'env-block',reason:'cleanup-unverified',cleanup:'failed'});assert.equal(result.status,'env-block')}finally{await rm(dir,{recursive:true,force:true})}
});
