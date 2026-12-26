/**
 * Purpose: materialize a compact run summary from the current Playwright report
 * and the single case result into one run directory.
 * Layer: standalone Android reporting script (CLI entry, driven by
 * RN_ANDROID_RUN_ID). Reads .reports/runs/<id>/report.json and the one artifact
 * folder's result.json; writes result.json, run.json and run.log back into that
 * run directory and owns only those output files.
 * Fail-closed: aborts unless the report yields exactly one test result and one
 * artifact folder, so a partial or ambiguous report never yields a summary.
 */
import {readFile,writeFile,readdir} from 'node:fs/promises';
import path from 'node:path';
const id=process.env.RN_ANDROID_RUN_ID;
if(!id || !/^[a-z0-9-]+$/.test(id)) throw Error('invalid Android run id');
const dir=path.resolve(import.meta.dirname,'../.reports/runs',id);
const report=JSON.parse(await readFile(path.join(dir,'report.json'),'utf8'));
const results=[];
/**
 * Flatten a Playwright JSON report tree into {title,status} pairs.
 * Visits `specs[].tests[].results[]` at each node and recurses into nested
 * `suites[]` depth-first; appends to the module-level `results` accumulator and
 * returns nothing. Caller relies on the result count to fail closed on shape.
 */
function visit(suite){for(const spec of suite.specs||[])for(const t of spec.tests||[])for(const r of t.results||[])results.push({title:spec.title,status:r.status});for(const s of suite.suites||[])visit(s);}
for(const s of report.suites||[])visit(s);
const artifacts=path.join(dir,'artifacts');
const folders=(await readdir(artifacts,{withFileTypes:true})).filter(x=>x.isDirectory());
if(results.length!==1 || folders.length!==1) throw Error('unexpected report shape');
const result=JSON.parse(await readFile(path.join(artifacts,folders[0].name,'result.json'),'utf8'));
await writeFile(path.join(dir,'result.json'),JSON.stringify(result,null,2)+'\n');
await writeFile(path.join(dir,'run.json'),JSON.stringify({runId:id,startTime:report.stats?.startTime,stats:report.stats,tests:results},null,2)+'\n');
await writeFile(path.join(dir,'run.log'),`Playwright status: ${results[0].status}\nCase status: ${result.status}\nReason: ${result.reason||'none'}\nScreenshots: ${result.screenshots?.status||'unknown'}\n`);
console.log(JSON.stringify({testStatus:results[0].status,caseStatus:result.status}));
