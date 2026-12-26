/**
 * Offline unit/integration tests for the watchdog core and supervisor using
 * temporary directories and fixture workers — no device, no network, no Codex.
 * Layer: node:test suite. Helpers below build synthetic run evidence; each test's
 * intent is stated by its own title.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {deflateSync} from 'node:zlib';
import {acquireLock, alive, atomicJson, buildQueue, evaluateEvidence, evaluateQueue, flattenReport, sha} from './core.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(here,'../..');
// Promise delay in ms; used by the polling helper below.
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// Poll fn every 100ms up to ms (default 8000); returns void when truthy, throws
// 'timeout' otherwise. ms is a wall-clock budget, not a retry count.
async function until(fn,ms=8000) {const end=Date.now()+ms;while(Date.now()<end){if(fn()) return;await delay(100);}throw new Error('timeout');}
// Build a valid >1KB RGB PNG (IHDR/IDAT/IEND with correct CRC32) that plausibleImage
// accepts as a redacted-screenshot fixture. Dimensions are 32x32.
function testPng() {
  const crc=bytes=>{let c=0xffffffff;for(const b of bytes){c^=b;for(let i=0;i<8;i++) c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;};
  const chunk=(name,payload)=>{const n=Buffer.from(name),length=Buffer.alloc(4),sum=Buffer.alloc(4);length.writeUInt32BE(payload.length);sum.writeUInt32BE(crc(Buffer.concat([n,payload])));return Buffer.concat([length,n,payload,sum]);};
  const w=32,h=32,header=Buffer.alloc(13);header.writeUInt32BE(w,0);header.writeUInt32BE(h,4);header[8]=8;header[9]=2;
  const raw=Buffer.alloc(h*(w*3+1));for(let y=0;y<h;y++)for(let x=0;x<w*3;x++)raw[y*(w*3+1)+1+x]=(x*73+y*97+x*y*23)&255;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}

test('PC discovery mapping preserves skipped test identities',()=>{
  const report={suites:[{file:'specs/ROW-1.spec.mjs',suites:[{specs:[{id:'one',tests:[{expectedStatus:'skipped',results:[]}]}]}]}]};
  assert.equal(flattenReport(report)[0].id,'one');
  assert.equal(flattenReport(report)[0].expectedStatus,'skipped');
});

test('queue includes absent mobile files and cannot turn a PC stub into a pass',()=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'rn-watchdog-'));
  try {
    mkdirSync(path.join(dir,'test/specs'),{recursive:true});mkdirSync(path.join(dir,'android/specs'),{recursive:true});
    writeFileSync(path.join(dir,'test/specs/ROW-1.spec.mjs'),'const stub: true; test.skip(true, "stub")');
    writeFileSync(path.join(dir,'test/specs/ROW-1.assert.json'),'{}');
    const rows=buildQueue(dir,new Map([['ROW-1.spec.mjs',['pc-id:']]]));
    assert.equal(rows[0].pcSourceKind,'skip-stub');
    assert.equal(rows[0].hashes.androidSpec,null);
    assert.equal(evaluateQueue(dir,rows)[0].status,'pending');
    assert.throws(()=>buildQueue(dir,new Map()),/pc-file-discovery-mismatch/);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('strict gate rejects skip, stale source, incomplete contract, missing screenshots and later failure',()=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'rn-watchdog-'));
  try {
    const row={source:'ROW-1.spec.mjs',testIds:['pc:'],pcSourceKind:'review-for-reuse',caseSourceSha256:null,
      caseIds:[],requiredAssertionIds:['A1'],contractSourceMatches:true,
      hashes:{pcSpec:'1',pcContract:'2',androidSpec:'3',androidContract:'4',support:'5'}};
    const runId='run-one', d=path.join(dir,'android/.reports/runs',runId);mkdirSync(d,{recursive:true});
    const put=(name,data)=>atomicJson(path.join(d,name),data);
    const report={stats:{expected:1,skipped:0,unexpected:0,flaky:0},errors:[],suites:[{file:'ROW-1.spec.mjs',specs:[
      {id:'android',file:'ROW-1.spec.mjs',tests:[{projectId:'',expectedStatus:'passed',results:[{status:'passed'}]}]}]}]};
    const meta={runId,source:row.source,hashes:row.hashes,caseSourceSha256:null,startedAt:'2026-12-17T00:00:00Z',
      finishedAt:'2026-12-17T00:01:00Z',execution:'android-playwright-usb',exitCode:0};
    const bytes=testPng();assert.ok(bytes.length>1024);writeFileSync(path.join(d,'redacted.png'),bytes);writeFileSync(path.join(d,'run.log'),'ok');
    const proof={runId,caseMap:[{pcTestId:'pc:',androidTestId:'android:'}],assertions:[{id:'A1',status:'passed'}],
      device:{kind:'android-usb',package:'com.lqoasispteltd.redname.hybrid',environment:'test',sameSessionVerified:true},
      oracle:{status:'valid',freshness:'verified'},input:{deliveryVerified:true},steps:[{status:'passed',
        before:{authority:'live-session',connectionHash:'a'.repeat(64),sampleAt:'2026-12-17T00:00:01Z'},
        after:{authority:'live-session',connectionHash:'a'.repeat(64),sampleAt:'2026-12-17T00:00:02Z'}}],
      screenshots:{status:'verified',items:[{file:'redacted.png',redactionVerified:true,redactionMethod:'fixture',sha256:sha(bytes)}]}};
    put('run.json',meta);put('report.json',report);put('result.json',{runId,status:'passed'});put('proof.json',proof);
    assert.equal(evaluateEvidence(dir,row,runId).ok,true);
    const junk=Buffer.alloc(2048,1);writeFileSync(path.join(d,'redacted.png'),junk);proof.screenshots.items[0].sha256=sha(junk);put('proof.json',proof);
    assert.equal(evaluateEvidence(dir,row,runId).reason,'redacted-evidence-missing');
    writeFileSync(path.join(d,'redacted.png'),bytes);proof.screenshots.items[0].sha256=sha(bytes);put('proof.json',proof);
    report.stats.skipped=1;put('report.json',report);assert.equal(evaluateEvidence(dir,row,runId).ok,false);
    report.stats.skipped=0;put('report.json',report);
    assert.equal(evaluateEvidence(dir,{...row,hashes:{...row.hashes,pcSpec:'changed'}},runId).ok,false);
    proof.assertions=[];put('proof.json',proof);assert.equal(evaluateEvidence(dir,row,runId).reason,'business-coverage-incomplete');
    proof.assertions=[{id:'A1',status:'passed'}];proof.screenshots.items[0].redactionVerified=false;put('proof.json',proof);
    assert.equal(evaluateEvidence(dir,row,runId).reason,'redacted-evidence-missing');
    proof.screenshots.items[0].redactionVerified=true;put('proof.json',proof);
    assert.equal(evaluateQueue(dir,[row],{[row.source]:[runId,'new-failed-run']})[0].status,'pending');
    assert.equal(evaluateEvidence(dir,{...row,pcSourceKind:'skip-stub',caseIds:[]},runId).ok,false);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('lock excludes concurrent owners and reclaims a dead owner',()=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),'rn-watchdog-lock-'));
  try {
    const first=acquireLock(dir);assert.throws(()=>acquireLock(dir),/watchdog-already-running/);first.release();
    atomicJson(path.join(dir,'watchdog.lock'),{pid:2147483647,token:'old'});
    const second=acquireLock(dir);assert.equal(second.owner.pid,process.pid);second.release();
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('supervisor restarts failed worker, excludes second instance and stops gracefully',async()=>{
  const stateDir=path.join(root,'android/.reports/watchdog',`test-${randomUUID()}`);
  mkdirSync(stateDir,{recursive:true});
  const cmd=[path.join(here,'daemon.mjs'),'--mode','fixture','--state-dir',stateDir];
  const supervisor=spawn(process.execPath,cmd,{cwd:root,stdio:'ignore',windowsHide:true});
  let other;
  try {
    await until(()=>existsSync(path.join(stateDir,'watchdog.lock')));
    other=spawn(process.execPath,cmd,{cwd:root,stdio:'ignore',windowsHide:true});
    const code=await new Promise(resolve=>other.once('exit',resolve));assert.equal(code,3);
    await until(()=>existsSync(path.join(stateDir,'fixture-starts.txt')) && readFileSync(path.join(stateDir,'fixture-starts.txt'),'utf8').trim().split('\n').length>=2);
    writeFileSync(path.join(stateDir,'stop.request'),'stop');
    await new Promise((resolve,reject)=>{supervisor.once('exit',resolve);setTimeout(()=>reject(new Error('stop timeout')),8000).unref();});
    const state=JSON.parse(readFileSync(path.join(stateDir,'state.json'),'utf8'));
    assert.equal(state.status,'stopped-by-request');
    assert.equal(existsSync(path.join(stateDir,'watchdog.lock')),false);
  } finally {
    if (supervisor.exitCode===null) supervisor.kill();
    if (other && other.exitCode===null) other.kill();
    rmSync(stateDir,{recursive:true,force:true});
  }
});

test('restarted supervisor waits for its still-running previous worker',async()=>{
  const stateDir=path.join(root,'android/.reports/watchdog',`test-${randomUUID()}`);mkdirSync(stateDir,{recursive:true});
  const old=spawn(process.execPath,['-e','setTimeout(()=>{},1800)'],{cwd:root,stdio:'ignore',windowsHide:true});
  atomicJson(path.join(stateDir,'worker.json'),{pid:old.pid,attempt:'fixture-old',startedAt:new Date().toISOString()});
  const supervisor=spawn(process.execPath,[path.join(here,'daemon.mjs'),'--mode','fixture','--state-dir',stateDir],
    {cwd:root,stdio:'ignore',windowsHide:true});
  try {
    await until(()=>existsSync(path.join(stateDir,'state.json')));
    assert.equal(JSON.parse(readFileSync(path.join(stateDir,'state.json'),'utf8')).status,'recovering-existing-worker');
    assert.equal(existsSync(path.join(stateDir,'fixture-starts.txt')),false);
    await until(()=>existsSync(path.join(stateDir,'fixture-starts.txt')),8000);
    writeFileSync(path.join(stateDir,'stop.request'),'stop');
    await new Promise((resolve,reject)=>{supervisor.once('exit',resolve);setTimeout(()=>reject(new Error('stop timeout')),8000).unref();});
  } finally {
    if (supervisor.exitCode===null) supervisor.kill();
    if (old.exitCode===null) old.kill();
    rmSync(stateDir,{recursive:true,force:true});
  }
});

test('reload waits for worker completion and replaces only its own supervisor',async()=>{
  const stateDir=path.join(root,'android/.reports/watchdog',`test-${randomUUID()}`);mkdirSync(stateDir,{recursive:true});
  const daemon=path.join(here,'daemon.mjs'), statePath=path.join(stateDir,'state.json');
  const original=spawn(process.execPath,[daemon,'--mode','fixture','--state-dir',stateDir],{cwd:root,stdio:'ignore',windowsHide:true});
  let reload, newPid;
  try {
    await until(()=>existsSync(statePath));const instance=JSON.parse(readFileSync(statePath,'utf8')).instance;
    reload=spawn(process.execPath,[path.join(here,'reload-when-idle.mjs'),'--fixture','--state-dir',stateDir],
      {cwd:root,stdio:'ignore',windowsHide:true});
    await until(()=>{try{return JSON.parse(readFileSync(statePath,'utf8')).instance!==instance;}catch{return false;}},12000);
    const state=JSON.parse(readFileSync(statePath,'utf8'));newPid=state.watchdogPid;
    assert.notEqual(newPid,original.pid);
    writeFileSync(path.join(stateDir,'stop.request'),'stop');
    await until(()=>!alive(newPid),8000);
  } finally {
    if (original.exitCode===null) original.kill();
    if (reload && reload.exitCode===null) reload.kill();
    if (newPid && alive(newPid)) {try {process.kill(newPid);} catch {}}
    rmSync(stateDir,{recursive:true,force:true});
  }
});
