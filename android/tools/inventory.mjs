/**
 * Read-only PC source inventory of specs, contracts, flows and assertions,
 * emitted to android/.reports/inventory/pc-specs.json for migration triage.
 * Layer: offline tools script; reads only test/specs and android/specs, writes
 * only that report. Never treats a copy or missing evidence as a pass.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const pc = path.join(root, 'test/specs');
const android = path.join(root, 'android/specs');
const dest = path.join(root, 'android/.reports/inventory');
// SHA-256 hex digest of a Buffer; used for identity/change detection, not a pass signal.
const digest = b => createHash('sha256').update(b).digest('hex');
// Route work for review using literal PC dependencies. These buckets do not
// assert mobile support, runnable preconditions, or complete instrumentation.
const batchRules=[
  ['G-multiplayer',/\b(?:multiplayer|party|chat|social|friend|observation-peer)\b/i],
  ['F-security-world',/\b(?:alarm|security|surveillance|cameraGuard|door|robbery|police|fencing)\b/i],
  ['E-combat-identity',/\b(?:combat|weapon|mask|identity|gun|damage|downed|armor|criminal)\b/i],
  ['D-vehicles',/\b(?:vehicle|driving|drive|trunk|garage|parking|boat)\b/i],
  ['C-inventory-economy',/\b(?:inventory|bag|loot|box|container|wallet|bank|economy|cash|shop|cargo)\b/i],
  ['B-progress-travel',/\b(?:guideDone|guideFlags|prison|prologue|story|quest|travel|locId)\b/i],
  ['A-motion-input',/\b(?:move-direction|walk|motion|navigation|stand|action\.move)\b/i],
  ['A-session-ui',/\b(?:session|start|dialogue|ui|panel|language|lang|hud|prompt|env-init|input|ready|scene)\b/i],
];
const names = (await readdir(pc)).filter(n => n.endsWith('.spec.mjs')).sort();
const rows = [];
for (const name of names) {
  const code = await readFile(path.join(pc, name));
  const specText=code.toString('utf8');
  const contract = name.replace(/\.spec\.mjs$/, '.assert.json');
  let contractHash = null, pcContract = null;
  try {
    const bytes=await readFile(path.join(pc,contract));
    contractHash=digest(bytes);
    pcContract=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const flows = [...new Set([...specText.matchAll(/(?:from\s*|import\s*\()\s*["']\.\.\/flows\/([^"']+)["']/g)].map(m => m[1]))].sort();
  const assertions=(pcContract?.assertions ?? []).map(({id,kind,oracle,op})=>({id,kind,oracle,op}));
  const signals=[...flows,...assertions.map(a=>a.oracle)].filter(s=>typeof s==='string').join(' ');
  const candidateBatches=batchRules.filter(([,pattern])=>pattern.test(signals)).map(([batch])=>batch);
  const skipStub=/\bstub:\s*true\b/.test(specText) && /expect\(executed\.length[^\n]*\)\.toBe\(0\)/.test(specText) &&
    /\btest\.skip\(true,/.test(specText);
  const batch=/^ROW-01(?:2(?:-014)?|3|4)\.spec\.mjs$/.test(name) ? 'P0-prison' :
    skipStub ? 'H-build-from-case-source' : candidateBatches[0] ?? 'I-manual-review';
  const stubSource=skipStub ? {
    workItem:/\bwi:\s*"(DEV-[A-Z0-9-]+)"/.exec(specText)?.[1] ?? null,
    caseIds:[...new Set(specText.match(/\bconst CASE_IDS\s*=\s*\[([^\]]*)\]/)?.[1].match(/RN-\d{4}-\d{4}/g) ?? [])],
  } : null;
  let migrated=null;
  try {
    const declared = JSON.parse(await readFile(path.join(android,contract),'utf8'));
    await readFile(path.join(android,name));
    if (declared.sourceSpec !== `test/specs/${name}` || declared.sourceContract !== `test/specs/${contract}`)
      throw new Error(`Android contract source mismatch: ${name}`);
    migrated={spec:`android/specs/${name}`,status:declared.migrationStatus ?? 'implementation-needs-review'};
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  rows.push({source:name, sha256:digest(code), contract:contractHash ? contract : null, contractSha256:contractHash,
    caseId:pcContract?.caseId ?? null, caseSource:pcContract?.caseSource ?? null, flows, assertions, batch, candidateBatches,
    pcSourceKind:skipStub?'skip-stub':'review-for-reuse', stubSource,
    androidStatus:migrated?.status ?? 'unmigrated', androidSpec:migrated?.spec ?? null, deviceVerdict:'not-evaluated'});
}
const androidStatusCounts=Object.create(null);
const batchCounts=Object.create(null);
for (const row of rows) {
  androidStatusCounts[row.androidStatus]=(androidStatusCounts[row.androidStatus]??0)+1;
  batchCounts[row.batch]=(batchCounts[row.batch]??0)+1;
}
await mkdir(dest, {recursive:true});
const summary={total:rows.length,missingContracts:rows.filter(r=>!r.contract).length,
  totalAssertions:rows.reduce((n,row)=>n+row.assertions.length,0),
  pcSkipStubs:rows.filter(r=>r.pcSourceKind==='skip-stub').length,androidStatusCounts,batchCounts};
await writeFile(path.join(dest, 'pc-specs.json'), JSON.stringify({generatedAt:new Date().toISOString(), ...summary, rows}, null, 2)+'\n');
console.log(JSON.stringify({...summary, output:'android/.reports/inventory/pc-specs.json'}));
