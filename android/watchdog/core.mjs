/**
 * Shared primitives for the Android watchdog: hashing, atomic JSON, PID liveness,
 * exclusive locking, Playwright discovery, queue construction and fail-closed
 * evidence evaluation. Layer: library consumed by daemon.mjs, control helpers and
 * tests; it holds no long-lived state. All filesystem writes are atomic and limited
 * to caller-provided paths; it never launches tests or mutates device/session state.
 */
import {createHash, randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync, openSync, closeSync} from 'node:fs';
import path from 'node:path';

// SHA-256 hex digest of a string/Buffer; used for file and support-tree identity.
export const sha = value => createHash('sha256').update(value).digest('hex');
// Parse UTF-8 JSON, tolerating a leading BOM; throws on malformed input.
export const readJson = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
// Write JSON via a unique temp file + rename so readers never see partial state.
// On rename failure the temp file is removed and the error rethrown.
export function atomicJson(file, value) {
  mkdirSync(path.dirname(file), {recursive:true});
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, {flag:'wx'});
  try { renameSync(tmp, file); } catch (error) { try { unlinkSync(tmp); } catch {} throw error; }
}
// True when pid is a positive integer and the process exists. EPERM (signalled but
// not ours) counts as alive; ESRCH means gone. Invalid pids are false.
export function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (e) { return e.code !== 'ESRCH'; }
}

// An exclusive recovery claim prevents two starters from unlinking each other's lock.
// A stale recovery claim is deliberately not reclaimed automatically.
// Returns {owner, release()}; release() only unlinks when the token still matches,
// so a late owner cannot delete a successor's lock. Throws lock-recovery-busy,
// lock-owner-invalid or watchdog-already-running.
export function acquireLock(dir) {
  mkdirSync(dir, {recursive:true});
  const file=path.join(dir,'watchdog.lock'), recovery=path.join(dir,'recovery.lock');
  const owner={pid:process.pid,token:randomUUID(),startedAt:new Date().toISOString()};
  let recoveryFd;
  try { recoveryFd=openSync(recovery,'wx'); }
  catch { throw new Error('lock-recovery-busy'); }
  try {
    if (existsSync(file)) {
      let prior;
      try { prior=readJson(file); } catch { throw new Error('lock-owner-invalid'); }
      if (alive(prior.pid)) throw new Error('watchdog-already-running');
      unlinkSync(file);
    }
    const fd=openSync(file,'wx');
    try { writeFileSync(fd,JSON.stringify(owner)); } finally { closeSync(fd); }
  } finally { closeSync(recoveryFd); try { unlinkSync(recovery); } catch {} }
  return {owner, release() { try { if (readJson(file).token===owner.token) unlinkSync(file); } catch {} }};
}

// Recursively flatten Playwright suites into {file,id,projectId,expectedStatus,results}.
// Paths are normalised to forward slashes; results are kept for evidence checks.
function collectSpecs(suite, collected=[]) {
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests ?? []) {
      collected.push({file:(spec.file ?? suite.file ?? '').replaceAll('\\','/'), id:spec.id,
        projectId:test.projectId ?? '', expectedStatus:test.expectedStatus, results:test.results ?? []});
    }
  }
  for (const child of suite.suites ?? []) collectSpecs(child,collected);
  return collected;
}
// Entry point for collectSpecs over a report's top-level suites.
export function flattenReport(report) { return (report.suites ?? []).flatMap(s=>collectSpecs(s)); }

// Playwright discovery is authoritative, including statically skipped tests. Never
// persist the full report/config, which could contain local environment details.
// Resolves {ok}: true only on exit code 0 within timeout. Spawn failure, error
// events and timeouts resolve false; the child is killed on timeout, no output kept.
export function collectStatus(command,args,{cwd,timeout=60000,env=process.env}={}) {
  return new Promise(resolve=>{
    let child;try {child=spawn(command,args,{cwd,env,windowsHide:true,stdio:'ignore'});}
    catch {resolve({ok:false});return;}
    let done=false,over=false;
    // Settle once: clear the timer and resolve ok only if no timeout occurred.
    const finish=(code)=>{if(done)return;done=true;clearTimeout(timer);resolve({ok:!over && code===0});};
    child.once('error',()=>finish(null));child.once('close',finish);
    const timer=setTimeout(()=>{over=true;child.kill();},timeout);
  });
}
// Run Playwright --list with the discovery reporter into a temp JSON file, then
// build Map<specFileName, [`${id}:${projectId}`...]>. Rejects files outside specs/,
// duplicate ids and empty discovery; the temp file is always removed.
export async function discoverPc(root) {
  const cli=path.join(root,'test/node_modules/@playwright/test/cli.js');
  const reporter=path.join(root,'android/watchdog/pc-discovery-reporter.mjs');
  const tmpDir=path.join(root,'android/.reports/watchdog/discovery');mkdirSync(tmpDir,{recursive:true});
  const temporary=path.join(tmpDir,`${randomUUID()}.json`);
  const env={...process.env,RN_ANDROID_WATCHDOG_DISCOVERY:temporary};
  const result=await collectStatus(process.execPath,[cli,'test','--config=test/playwright.config.mjs','--list',`--reporter=${reporter}`],
    {cwd:root,timeout:60000,env});
  let tests;try { if(result.ok) tests=readJson(temporary).tests; } catch {} finally {try {unlinkSync(temporary);} catch {}}
  if (!Array.isArray(tests) || !tests.length) throw new Error('pc-discovery-failed');
  const out=new Map();
  for (const t of tests) {
    if (!/^specs\/[A-Za-z0-9_-]+\.spec\.mjs$/.test(t.file) || typeof t.id !== 'string')
      throw new Error('pc-discovery-outside-specs');
    const name=path.posix.basename(t.file);
    const key=`${t.id}:${t.projectId}`;
    const ids=out.get(name) ?? [];
    if (ids.includes(key)) throw new Error('pc-discovery-duplicate');
    ids.push(key); out.set(name,ids);
  }
  return out;
}

// List .mjs/.js/.json files under dir (excluding *.test.mjs) with a posix rel path.
// Rejects symlinks; fails closed on any link in the support tree.
function filesRecursive(dir, prefix='') {
  if (!existsSync(dir)) return [];
  return readdirSync(dir,{withFileTypes:true}).flatMap(e=>{
    const rel=path.posix.join(prefix,e.name), full=path.join(dir,e.name);
    if (e.isSymbolicLink()) throw new Error('support-symlink');
    return e.isDirectory()?filesRecursive(full,rel):e.isFile() && /\.(?:mjs|js|json)$/.test(e.name) && !/\.test\.mjs$/.test(e.name) ? [{rel,full}] : [];
  });
}
// Stable hash of device/, flows/, fixtures.mjs and playwright.android.config.mjs,
// sorted by rel path. Any support change invalidates previously accepted evidence.
export function supportHash(root) {
  const android=path.join(root,'android'), files=[];
  for (const d of ['device','flows']) for (const x of filesRecursive(path.join(android,d),d)) files.push(x);
  for (const name of ['fixtures.mjs','playwright.android.config.mjs']) {
    const full=path.join(android,name); if (existsSync(full)) files.push({rel:name,full});
  }
  return sha(files.sort((a,b)=>a.rel.localeCompare(b.rel)).map(f=>`${f.rel}:${sha(readFileSync(f.full))}`).join('\n'));
}
// SHA-256 of a file, or null when absent — null is a meaningful "not provided" value.
const hashFile = f => existsSync(f) ? sha(readFileSync(f)) : null;
// Build one row per PC spec: test ids, stub/reuse classification, case/source hashes,
// required assertion ids and contract-source match. Throws if discovery and spec
// file sets disagree; hashes are the baseline later evidence must reproduce.
export function buildQueue(root, discovered) {
  const pc=path.join(root,'test/specs'), mobile=path.join(root,'android/specs');
  const names=readdirSync(pc).filter(n=>n.endsWith('.spec.mjs')).sort();
  if (!names.length || names.some(n=>!discovered.has(n)) || [...discovered.keys()].some(n=>!names.includes(n)))
    throw new Error('pc-file-discovery-mismatch');
  const support=supportHash(root);
  return names.map(name=>{
    const contract=name.replace(/\.spec\.mjs$/,'.assert.json');
    const pcSpec=path.join(pc,name), pcContract=path.join(pc,contract);
    const androidSpec=path.join(mobile,name), androidContract=path.join(mobile,contract);
    const content=readFileSync(pcSpec,'utf8');
    const stub=/\bstub:\s*true\b/.test(content) && /\btest\.skip\(true,/.test(content);
    let source=null, declared=null;
    try { declared=readJson(pcContract); source=declared.caseSource ?? null; } catch {}
    let androidDeclared=null;
    try { androidDeclared=readJson(androidContract); } catch {}
    let caseSourceSha256=null;
    if (typeof source==='string' && /^case-packs\/[A-Za-z0-9_./-]+$/.test(source) && !source.split('/').includes('..'))
      caseSourceSha256=hashFile(path.join(root,source));
    const requiredAssertionIds=(declared?.assertions ?? []).filter(a=>a.kind!=='info').map(a=>a.id).filter(x=>typeof x==='string');
    const caseIds=stub ? [...new Set((content.match(/\bconst CASE_IDS\s*=\s*\[([^\]]*)\]/)?.[1] ?? '').match(/RN-\d{4}-\d{4}/g) ?? [])] : [];
    return {source:name, testIds:discovered.get(name), pcSourceKind:stub?'skip-stub':'review-for-reuse',caseId:declared?.caseId ?? null,
      caseSource:source, caseSourceSha256, requiredAssertionIds, caseIds,
      hashes:{pcSpec:hashFile(pcSpec),pcContract:hashFile(pcContract),androidSpec:hashFile(androidSpec),
        androidContract:hashFile(androidContract),support},
      contractSourceMatches:androidDeclared?.sourceSpec===`test/specs/${name}` &&
        androidDeclared?.sourceContract===`test/specs/${contract}`};
  });
}

// True when child is strictly inside base (not equal, not via `..` or absolute).
function within(base, child) { const rel=path.relative(base,child); return rel!=='' && !rel.startsWith('..') && !path.isAbsolute(rel); }
// Resolve a run-relative evidence path, rejecting absolute paths, escapes, missing
// files and any symlink component. Returns the absolute path or null (fail closed).
function safeEvidenceFile(runDir, rel) {
  if (typeof rel!=='string' || !rel || path.isAbsolute(rel)) return null;
  const full=path.resolve(runDir,rel);
  if (!within(runDir,full) || !existsSync(full)) return null;
  // No evidence symlinks: screenshots and the proof must be local to this run.
  const pieces=path.relative(runDir,full).split(path.sep); let at=runDir;
  for (const p of pieces) { at=path.join(at,p); if (statSync(at,{throwIfNoEntry:false}) === undefined) return null;
    if (readdirSymlink(at)) return null; }
  return full;
}
// True when p itself is a symbolic link (used while walking evidence components).
function readdirSymlink(p) { return lstatSync(p).isSymbolicLink(); }
// Cheap format check: PNG must carry IHDR/IEND and sane dimensions; JPEG must have
// SOI/EOI. This is not a redaction proof — that must come from separate evidence.
function plausibleImage(file) {
  const data=readFileSync(file);
  const png=Buffer.from([137,80,78,71,13,10,26,10]);
  if (data.length>=45 && data.subarray(0,8).equals(png) && data.toString('ascii',12,16)==='IHDR' &&
      data.toString('ascii',data.length-8,data.length-4)==='IEND') {
    const width=data.readUInt32BE(16),height=data.readUInt32BE(20);
    return width>0 && height>0 && width<=65535 && height<=65535;
  }
  // JPEG must at least have a complete SOI/EOI envelope. Redaction still
  // requires independent proof; a file signature cannot establish privacy.
  return data.length>4 && data[0]===0xff && data[1]===0xd8 && data.at(-2)===0xff && data.at(-1)===0xd9;
}

// The proof schema is deliberately fail-closed. A report or a result alone cannot
// establish device ownership, same-run state, action delivery or redaction.
// Returns {ok,reason}; every gate must pass, including hash/source continuity,
// all-passed Playwright stats, complete case mapping, live-session input/steps and
// verified redacted screenshots. reason is a stable short code for diagnostics.
export function evaluateEvidence(root, row, runId) {
  if (!/^[a-z0-9-]+$/.test(runId ?? '')) return {ok:false,reason:'invalid-run-id'};
  const runDir=path.resolve(root,'android/.reports/runs',runId);
  if (!existsSync(runDir) || lstatSync(runDir).isSymbolicLink()) return {ok:false,reason:'missing-run-evidence'};
  // Read a run-relative JSON file through safeEvidenceFile; throws on invalid path.
  const get = name => { const file=safeEvidenceFile(runDir,name);if(!file) throw new Error('invalid-evidence-path');return readJson(file); };
  let meta, report, result, proof;
  try { meta=get('run.json'); report=get('report.json'); result=get('result.json'); proof=get('proof.json'); }
  catch { return {ok:false,reason:'missing-run-evidence'}; }
  if (![meta, result, proof].every(x=>x.runId===runId) || meta.source!==row.source ||
      Object.keys(row.hashes).some(key=>meta.hashes?.[key]!==row.hashes[key]) ||
      meta.caseSourceSha256!==row.caseSourceSha256 || !row.hashes.pcContract ||
      !row.hashes.androidSpec || !row.hashes.androidContract || !row.contractSourceMatches ||
      (row.pcSourceKind==='skip-stub' && !row.caseSourceSha256)) return {ok:false,reason:'source-or-contract-changed'};
  if (!Number.isFinite(Date.parse(meta.startedAt)) || !Number.isFinite(Date.parse(meta.finishedAt)) ||
      Date.parse(meta.finishedAt)<Date.parse(meta.startedAt) ||
      meta.execution!=='android-playwright-usb' || meta.exitCode!==0 || result.status!=='passed' ||
      (row.caseId && result.caseId!==row.caseId))
    return {ok:false,reason:'run-not-passed'};
  const st=report.stats ?? {};
  if (st.expected!==row.testIds.length || st.skipped!==0 || st.unexpected!==0 || st.flaky!==0 || (report.errors??[]).length)
    return {ok:false,reason:'playwright-not-all-passed'};
  const tests=flattenReport(report);
  if (tests.length!==row.testIds.length || tests.some(t=>path.posix.basename(t.file)!==row.source || t.expectedStatus!=='passed' ||
      t.results.length!==1 || t.results[0].status!=='passed')) return {ok:false,reason:'playwright-test-mismatch'};
  if (!Array.isArray(proof.caseMap) || proof.caseMap.length!==row.testIds.length ||
      new Set(proof.caseMap.map(x=>x.pcTestId)).size!==row.testIds.length ||
      new Set(proof.caseMap.map(x=>x.androidTestId)).size!==tests.length ||
      proof.caseMap.some(x=>!row.testIds.includes(x.pcTestId) || !tests.some(t=>`${t.id}:${t.projectId}`===x.androidTestId)))
    return {ok:false,reason:'case-mapping-incomplete'};
  if (row.requiredAssertionIds.some(id=>!proof.assertions?.some(x=>x.id===id && x.status==='passed')) ||
      (row.pcSourceKind==='skip-stub' && (!row.caseIds.length || row.caseIds.some(id=>
        !proof.businessCases?.some(x=>x.id===id && x.status==='passed')))))
    return {ok:false,reason:'business-coverage-incomplete'};
  if (proof.device?.kind!=='android-usb' || proof.device?.package!=='com.lqoasispteltd.redname.hybrid' ||
      proof.device?.environment!=='test' || proof.device?.sameSessionVerified!==true ||
      proof.oracle?.status!=='valid' || proof.oracle?.freshness!=='verified' || !(proof.input?.deliveryVerified===true ||
        (proof.input?.required===false && typeof proof.input?.reason==='string' && proof.input.reason.length>0)) ||
      !Array.isArray(proof.steps) || !proof.steps.length ||
      proof.steps.some(s=>s.status!=='passed' || s.before?.authority!=='live-session' || s.after?.authority!=='live-session' ||
        !/^[a-f0-9]{64}$/.test(s.before?.connectionHash??'') || s.before.connectionHash!==s.after?.connectionHash ||
        !Number.isFinite(Date.parse(s.before?.sampleAt)) || !Number.isFinite(Date.parse(s.after?.sampleAt)) ||
        Date.parse(s.before.sampleAt)>Date.parse(s.after.sampleAt) || Date.parse(s.before.sampleAt)<Date.parse(meta.startedAt) ||
        Date.parse(s.after.sampleAt)>Date.parse(meta.finishedAt)))
    return {ok:false,reason:'authority-or-input-unverified'};
  if (proof.screenshots?.status!=='verified' || !Array.isArray(proof.screenshots.items) || !proof.screenshots.items.length ||
      proof.screenshots.items.some(item=>{
        const f=safeEvidenceFile(runDir,item.file);
        return !f || item.redactionVerified!==true || typeof item.redactionMethod!=='string' || !item.redactionMethod ||
          statSync(f).size<=1024 || !plausibleImage(f) || hashFile(f)!==item.sha256;
      }) || !safeEvidenceFile(runDir,'run.log') || statSync(path.join(runDir,'run.log')).size===0)
    return {ok:false,reason:'redacted-evidence-missing'};
  return {ok:true,reason:'verified'};
}

// Mark each row passed only if its newest receipt run verifies; otherwise pending.
// Adds acceptedRunId and the failure reason for the supervisor to log.
export function evaluateQueue(root, rows, receipts={}) {
  return rows.map(row=>{
    const candidates=receipts[row.source] ?? [];
    const id=candidates.at(-1);
    const last=id?evaluateEvidence(root,row,id):{ok:false,reason:'no-verified-run'};
    const accepted=last.ok?id:null;
    return {...row,status:accepted?'passed':'pending',acceptedRunId:accepted,reason:last.reason};
  });
}
