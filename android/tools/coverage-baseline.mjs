/**
 * Read-only PC inventory plus conservative coverage candidates for Android
 * migration triage. Emits summary/files/rows/stub-business/extra-candidates/
 * anomalies/pc-dirty JSON under android/.reports/coverage/<run-id>. Layer:
 * offline tools script invoked as `node tools/coverage-baseline.mjs --run-id=<id>`;
 * reads only the PC test/ tree and writes only that run report. No candidate
 * here is a reviewed mapping, a device result or a pass.
 */
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {discoverPc} from '../watchdog/core.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const flag=process.argv.find(x=>x.startsWith('--run-id='));
const runId=flag?.slice('--run-id='.length);
if (!/^[a-z0-9-]{1,80}$/.test(runId??'')) throw new Error('coverage-run-id-required');
const out=path.join(root,'android/.reports/coverage',runId);
if (existsSync(out)) throw new Error('coverage-run-already-exists');
const packageName=process.env.RN_ANDROID_BASELINE_PACKAGE ?? 'com.lqoasispteltd.redname.hybrid';
if (!/^[A-Za-z][\w]*(?:\.[A-Za-z][\w]*)+$/.test(packageName)) throw new Error('invalid-package-name');
// Model/build values are observational metadata only, never credentials or
// proof that a device/session is bound. Unknown stays unknown.
// Whitelist an observed model/build string up to max chars; returns null when
// missing or outside [A-Za-z0-9._-]. Observational metadata, never identity proof.
const metaId=(value,max=80)=>typeof value==='string' && new RegExp(`^[A-Za-z0-9._-]{1,${max}}$`).test(value)?value:null;
const observedBuild={package:packageName,versionName:metaId(process.env.RN_ANDROID_BASELINE_VERSION),
  versionCode:metaId(process.env.RN_ANDROID_BASELINE_VERSION_CODE),
  observedAt:metaId(process.env.RN_ANDROID_BASELINE_OBSERVED_AT,40),source:'caller-observation-not-device-proof'};
const modelMeta={name:'Lumine2',endpointClass:'configured-shared-instance-ownership-unverified',
  protocol:'native-six-slice-keyboard-mouse',modelBuild:null,requestMade:false};
// Read UTF-8 text with a leading BOM removed.
const read=f=>readFileSync(f,'utf8').replace(/^\uFEFF/,'');
// Parse a BOM-tolerant JSON file; throws on missing or invalid content.
const json=f=>JSON.parse(read(f));
// SHA-256 hex of a byte buffer, used only for change detection.
const hash=b=>createHash('sha256').update(b).digest('hex');
// SHA-256 hex of a file, or null when it does not exist.
const hashFile=f=>existsSync(f)?hash(readFileSync(f)):null;
/**
 * Run a git command from the repo root with safe.directory set; resolves to
 * stdout only on exit 0, otherwise null. Spawn errors also resolve to null so
 * callers treat an unavailable git as missing baseline evidence.
 */
function git(args) {
  return new Promise(resolve=>{
    let out='',err='';const c=spawn('git',['-c','safe.directory=D:/codes/redname-agent-testing',...args],
      {cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});
    c.stdout.on('data',b=>{out+=b.toString('utf8')});c.stderr.on('data',b=>{err+=b.toString('utf8')});
    c.once('error',()=>resolve(null));c.once('close',code=>resolve(code===0?out:null));
  });
}
// Resolve a case-packs/csv-cases relative source path; null for outside paths
// or any '..' segment, so inventory never escapes the repo sources.
const sourcePath = s => {
  if(typeof s!=='string' || !/^(?:case-packs|csv-cases)\//.test(s) || s.split('/').includes('..')) return null;
  return path.resolve(root,...s.split('/'));
};
const sourceCache=new Map();
/**
 * Describe a case source by resolved path, sha256 and availability; for JSON
 * sources also expose the cases array. Caches per resolved path. Missing or
 * invalid sources are reported as a status, never treated as coverage evidence.
 */
function sourceInfo(s) {
  const p=sourcePath(s);if (!p || !existsSync(p)) return {path:s||null,sha256:null,status:'missing-or-unresolved'};
  if (!sourceCache.has(p)) {
    const value={path:s,sha256:hashFile(p),status:'available',cases:null};
    if(p.endsWith('.json')) try {value.cases=json(p).cases??null;}catch{value.status='invalid-json';}
    sourceCache.set(p,value);
  }
  return sourceCache.get(p);
}
// Extract de-duplicated RN-yyyy-nnnn business IDs from text; no match yields [].
const caseIds=text=>[...new Set(text.match(/RN-\d{4}-\d{4}/g)??[])];
// Sorted filenames in a directory with the given suffix.
const listNames=(d,suffix)=>readdirSync(d).filter(x=>x.endsWith(suffix)).sort();
const pcDir=path.join(root,'test/specs');
const specs=listNames(pcDir,'.spec.mjs'), contracts=listNames(pcDir,'.assert.json');
const initialHashes=new Map([...specs,...contracts].map(n=>[n,hashFile(path.join(pcDir,n))]));
const runnerPath=path.join(root,'test/runner/cases.json');
const initialRunnerHash=hashFile(runnerPath);
const discovery=await discoverPc(root);
const gitHead=(await git(['rev-parse','HEAD']))?.trim()??null;
const statusText=await git(['status','--porcelain=v1','-z','--untracked-files=all','--','test']);
if (!gitHead || statusText===null) throw new Error('git-baseline-unavailable');
// Git -z output may contain an additional destination path following rename.
// Store only normalized path/status; do not read or persist file contents.
const dirty=[];const tokens=statusText.split('\0').filter(Boolean);
for(let i=0;i<tokens.length;i++){
  const entry=tokens[i];if(entry.length<4)continue;
  const code=entry.slice(0,2),name=entry.slice(3).replaceAll('\\','/');
  dirty.push({status:code,path:name});if(/[RC]/.test(code) && tokens[i+1]) dirty.push({status:'rename-source',path:tokens[++i].replaceAll('\\','/')});
}
const runner=json(runnerPath);
const runnerCases=Array.isArray(runner.cases)?runner.cases:[];
const anomalies=[], rows=[], extras=[], fileMeta=[], stubBusiness=[];
const specSet=new Set(specs), contractSet=new Set(contracts);
for(const spec of specs) if(!contractSet.has(spec.replace(/\.spec\.mjs$/,'.assert.json'))) anomalies.push({type:'orphan-spec',spec});
for(const contract of contracts) if(!specSet.has(contract.replace(/\.assert\.json$/,'.spec.mjs'))) anomalies.push({type:'orphan-contract',contract});
for(const name of specs){
  const file=path.join(pcDir,name),code=read(file),lines=code.split(/\r?\n/),contract=name.replace(/\.spec\.mjs$/,'.assert.json');
  const contractFile=path.join(pcDir,contract);
  let c;try{c=json(contractFile)}catch{anomalies.push({type:'contract-missing-or-invalid',spec:name});continue;}
  const found=discovery.get(name)??[];
  if(!found.length)anomalies.push({type:'not-discovered',spec:name});
  const stub=/\bstub:\s*true\b/.test(code) && /expect\(executed\.length[^\n]*\)\.toBe\(0\)/.test(code) && /\btest\.skip\(true,/.test(code);
  const selected=runnerCases.filter(x=>typeof x.spec==='string' && x.spec.replaceAll('\\','/')===`test/specs/${name}`);
  const declaredIds=caseIds((/\bconst CASE_IDS\s*=\s*\[([^\]]*)\]/.exec(code)?.[1]??''));
  // Ranges such as RN-1127-0011~0013 must not silently drop interior IDs.
  // They remain review candidates, never proof that a particular assertion
  // belongs to every ID in a combined case.
  const runnerIds=selected.flatMap(item=>{
    const name=item.name??'', ids=caseIds(name);
    for(const match of name.matchAll(/\bRN-(\d{4})-(\d{4})\s*[~～–-]\s*(?:RN-\1-)?(\d{4})\b/g)){
      const start=Number(match[2]),end=Number(match[3]);
      if(end>=start && end-start<=100)for(let i=start;i<=end;i++)ids.push(`RN-${match[1]}-${String(i).padStart(4,'0')}`);
    }
    return ids;
  });
  let ids=stub?declaredIds:[...new Set(runnerIds)];
  // Some live specs are not registered in runner metadata. Header comments
  // supply candidates only; do not infer they prove per-assertion coverage.
  const headerIds=!stub && !ids.length?caseIds(lines.slice(0,25).join('\n')):[];
  if(headerIds.length)ids=headerIds;
  const idBasis=ids.length?(stub?'explicit-stub-case-ids':headerIds.length?'spec-header-candidate':
    ids.length>1?'runner-name-ambiguous-candidates':'runner-name-candidate'):'unmapped';
  if(!ids.length)ids=[null];
  const expected=Array.isArray(c.expected)?c.expected:[], asserts=Array.isArray(c.assertions)?c.assertions:[];
  const source=sourceInfo(c.caseSource);
  const pcHash=hashFile(file),contractHash=hashFile(contractFile);
  if(initialHashes.get(name)!==pcHash || initialHashes.get(contract)!==contractHash)throw new Error('pc-files-changed-during-discovery');
  const covered=new Set(), assertionIds=new Set(), handledLines=new Set();
  for(const a of asserts){
    if(typeof a?.id!=='string'||assertionIds.has(a.id))anomalies.push({type:'duplicate-or-invalid-assertion-id',spec:name,id:a?.id??null});
    assertionIds.add(a?.id);
    const valid=Number.isInteger(a?.expectedIndex)&&a.expectedIndex>=0&&a.expectedIndex<expected.length;
    if(valid)covered.add(a.expectedIndex); else anomalies.push({type:'expected-index-invalid',spec:name,id:a?.id??null,index:a?.expectedIndex??null});
    const loc=/^(.+\.spec\.mjs):(\d+)$/.exec(a?.specLocation??'');
    if(!loc || loc[1]!==name || Number(loc[2])<1 || Number(loc[2])>lines.length)
      anomalies.push({type:'spec-location-invalid',spec:name,id:a?.id??null,location:a?.specLocation??null});
    else {
      const lineNo=Number(loc[2]);handledLines.add(lineNo);
      if(!/\b(?:expect|assert|soft|poll)\b/.test(lines[lineNo-1]))
        anomalies.push({type:'spec-location-needs-review',spec:name,id:a.id,line:lineNo});
    }
    // A skip-stub assertion describes its control flow, not any of its
    // business IDs. Keep stub assertions separate from original business rows.
    for(const id of (stub?[null]:ids))rows.push({pcFile:`test/specs/${name}`,pcHash,pcContractHash:contractHash,
      businessId:id,businessIdBasis:stub?'stub-control-no-business-id':idBasis,assertionId:a?.id??null,expectedIndex:valid?a.expectedIndex:null,
      expected:valid?expected[a.expectedIndex]:null,originalKind:a?.kind??null,oracle:a?.oracle??null,
      pcEvidence:a?.evidence??null,sourceRef:c.caseSource??null,sourceSha256:source.sha256,
      mobileEquivalent:null,requiredCapabilities:[],actionProvider:null,mobileOracle:null,evidence:null,
      status:stub?'pc-stub-contract-not-business':'mapping-needs-review',blocker:stub?'rebuild-from-case-source':'manual-mapping-required'});
  }
  for(let i=0;i<expected.length;i++) if(!covered.has(i)){
    anomalies.push({type:'expected-without-assertion',spec:name,expectedIndex:i});
    for(const id of (stub?[null]:ids))rows.push({pcFile:`test/specs/${name}`,pcHash,pcContractHash:contractHash,businessId:id,
      businessIdBasis:stub?'stub-control-no-business-id':idBasis,assertionId:null,expectedIndex:i,expected:expected[i],originalKind:null,pcEvidence:null,
      sourceRef:c.caseSource??null,sourceSha256:source.sha256,mobileEquivalent:null,requiredCapabilities:[],
      actionProvider:null,mobileOracle:null,evidence:null,status:'expected-without-assertion',blocker:'manual-review-required'});
  }
  // Lexical candidates only: comments and unreachable code can match; no counts
  // produced here claim to be the actual number of extra executable test points.
  for(let i=0;i<lines.length;i++){
    const line=lines[i];if(/^\s*(?:\/\/|\*|\/\*)/.test(line))continue;
    const reasons=[];if(/\bexpect\s*(?:\.\w+)?\s*\(/.test(line)&&!handledLines.has(i+1))reasons.push('expect-not-at-contract-line');
    if(/\btest\.skip\s*\(/.test(line))reasons.push('skip-gate');
    if(/\b(?:finally|afterEach|afterAll)\b/.test(line))reasons.push('cleanup-or-finally');
    if(reasons.length)extras.push({pcFile:`test/specs/${name}`,line:i+1,reasons,status:'heuristic-needs-review'});
  }
  if(stub){
    if(!declaredIds.length)anomalies.push({type:'stub-no-explicit-business-id',spec:name});
    if(!Array.isArray(source.cases))anomalies.push({type:'stub-case-source-not-csv-cases',spec:name,source:c.caseSource??null});
    for(const id of declaredIds){
      const matches=Array.isArray(source.cases)?source.cases.filter(x=>x.caseId===id):[];
      if(matches.length!==1)anomalies.push({type:'stub-business-source-match',spec:name,businessId:id,matches:matches.length});
      const text=matches[0]?.['预期结果'];
      // Preserve exact source as a single unreviewed field; newline bullets are
      // not mechanically asserted to be separate product requirements.
      stubBusiness.push({pcFile:`test/specs/${name}`,pcHash,businessId:id,caseSource:c.caseSource??null,
        sourceSha256:source.sha256,sourceExpected:typeof text==='string'?text:null,assertionId:null,
        status:'business-reconstruction-required',blocker:matches.length===1?'pc-contract-is-skip-stub':'source-not-unique'});
    }
  }
  fileMeta.push({source:name,sha256:pcHash,contract,contractSha256:contractHash,caseSource:c.caseSource??null,
    caseSourceSha256:source.sha256,pcSourceKind:stub?'skip-stub':'review-for-reuse',discoveredTests:found.length,
    pcTestIds:found,businessIdCandidates:ids.filter(Boolean),businessIdBasis:idBasis,
    runnerMetadataRows:selected.length,androidSpecExists:existsSync(path.join(root,'android/specs',name))});
}
for(const name of discovery.keys())if(!specSet.has(name))anomalies.push({type:'discovered-outside-specs',spec:name});
for(const item of runnerCases){const s=item.spec?.replaceAll('\\','/');if(typeof s==='string'&&s.startsWith('test/specs/')&&!specSet.has(path.posix.basename(s)))anomalies.push({type:'runner-metadata-orphan',spec:s});}
if (JSON.stringify(specs)!==JSON.stringify(listNames(pcDir,'.spec.mjs')) ||
    JSON.stringify(contracts)!==JSON.stringify(listNames(pcDir,'.assert.json')) ||
    [...initialHashes].some(([name,digest])=>hashFile(path.join(pcDir,name))!==digest) ||
    hashFile(runnerPath)!==initialRunnerHash || [...sourceCache].some(([p,value])=>hashFile(p)!==value.sha256))
  throw new Error('pc-files-changed-during-inventory');
const uniqueStubIds=[...new Set(stubBusiness.map(x=>x.businessId))];
const byType={};for(const a of anomalies)byType[a.type]=(byType[a.type]??0)+1;
const ambiguousIds=fileMeta.filter(x=>x.businessIdBasis==='runner-name-ambiguous-candidates');
const summary={schemaVersion:1,runId,generatedAt:new Date().toISOString(),pcCommit:gitHead,pcDirtyEntries:dirty.length,
  specs:specs.length,contracts:contracts.length,discoveredTests:[...discovery.values()].reduce((n,x)=>n+x.length,0),
  contractAssertions:fileMeta.reduce((n,f)=>n+(json(path.join(pcDir,f.contract)).assertions??[]).length,0),
  candidateMappingRows:rows.length,unmappedBusinessFiles:fileMeta.filter(x=>x.businessIdBasis==='unmapped').length,
  ambiguousBusinessFiles:ambiguousIds.length,runnerMetadataSha256:initialRunnerHash,
  stubFiles:fileMeta.filter(x=>x.pcSourceKind==='skip-stub').length,stubBusinessOccurrences:stubBusiness.length,
  distinctStubBusinessIds:uniqueStubIds.length,heuristicExtraCandidates:extras.length,anomalyCounts:byType,
  reviewedMappings:0,androidDevicePassed:0,deviceVerdict:'not-evaluated',androidBuild:observedBuild,model:modelMeta,
  limitations:['business-id-candidates-are-not-reviewed',
    'extra-test-points-are-lexical-candidates','actual-device-results-not-evaluated',
    'source-may-change-during-inventory-check-before-use']};
mkdirSync(out,{recursive:true});
for(const [name,obj] of Object.entries({'summary.json':summary,'files.json':fileMeta,'rows.json':rows,
  'stub-business.json':stubBusiness,'extra-candidates.json':extras,'anomalies.json':anomalies,
  'pc-dirty.json':{capturedAt:summary.generatedAt,entries:dirty}}))
  writeFileSync(path.join(out,name),JSON.stringify(obj,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify(summary));
