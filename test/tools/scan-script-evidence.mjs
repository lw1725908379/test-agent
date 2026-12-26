#!/usr/bin/env node
/** 全量脚本校验与证据扫描：每个 maintained 脚本必须有硬断言、截图合同、最近 run 有 steps+shots 且 passed；并标记 skip 路径。 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const ROOT = process.cwd();
const SPEC_DIR = path.join(ROOT, 'test/specs');
const db = new DatabaseSync(path.join(ROOT, 'test/runner/tasks.db'));
db.exec('PRAGMA busy_timeout=5000');
const latest = new Map();
for (const r of db.prepare("SELECT c.case_id,c.status,c.steps_json,c.shots_json,r.id,r.lane,r.started_at,c.error FROM run_cases c JOIN runs r ON r.id=c.run_id ORDER BY r.started_at ASC").all()) {
  latest.set(String(r.case_id), r);
}
const rows = [];
const specs = fs.readdirSync(SPEC_DIR).filter((f) => /^ROW-.*\.spec\.mjs$/.test(f) && !/tmp/i.test(f)).map((f) => f.replace(/\.spec\.mjs$/, '')).sort();
for (const id of specs) {
  const src = fs.readFileSync(path.join(SPEC_DIR, `${id}.spec.mjs`), 'utf8');
  const stub = src.includes('stub: true') || src.includes('细动作未工程化') || src.includes('skip-before-init');
  const aFile = path.join(SPEC_DIR, `${id}.assert.json`);
  let hard = 0, ss = 0, aOk = false, aErr = null;
  if (fs.existsSync(aFile)) {
    try {
      const a = JSON.parse(fs.readFileSync(aFile, 'utf8')); aOk = true;
      hard = (a.assertions || []).filter((x) => x.kind === 'hard' || !x.kind).length;
      ss = (a.evidence?.screenshots || []).length;
    } catch (e) { aErr = String(e.message).slice(0, 120); }
  }
  const shotCalls = (src.match(/shotEvidence\s*\(|shot\s*\(|screenshot\s*\(/g) || []).length;
  const skipTest = (src.match(/test\.skip\s*\(/g) || []).length;
  const skipRow = (src.match(/skipRow\s*\(/g) || []).length;
  const r = latest.get(id) || null;
  let steps = 0, shots = 0;
  if (r) { try { steps = JSON.parse(r.steps_json || '[]').length; shots = JSON.parse(r.shots_json || '[]').length; } catch {} }
  const status = r?.status || 'never';
  const violations = [];
  if (stub) violations.push('stub');
  else {
    if (!aOk) violations.push('assert-missing-or-invalid');
    if (hard < 1) violations.push('no-hard-assertion');
    if (ss < 1 && shotCalls < 1) violations.push('no-screenshot-contract');
    if (status !== 'passed') violations.push(`latest-${status}`);
    if (status === 'passed' && (steps < 1 || shots < 1)) violations.push('passed-missing-steps-or-shots');
    if (skipTest + skipRow > 0) violations.push(`skip-paths(${skipTest + skipRow})`);
  }
  rows.push({ id, stub, assertOk: aOk, hardAssertions: hard, expectedScreenshots: ss, shotCalls, skipTest, skipRow, latestStatus: status, latestRunId: r?.id || null, latestLane: r?.lane || null, latestAt: r?.started_at ? new Date(r.started_at).toISOString() : null, steps, shots, latestError: r?.error || null, violations });
}
const real = rows.filter((r) => !r.stub);
const summary = {
  at: new Date().toISOString(), totalSpecs: rows.length, stubbed: rows.length - real.length, maintained: real.length,
  passedWithEvidence: real.filter((r) => r.latestStatus === 'passed' && r.steps > 0 && r.shots > 0 && r.hardAssertions > 0).length,
  unpassed: real.filter((r) => r.latestStatus !== 'passed').length,
  noHardAssertion: real.filter((r) => r.hardAssertions < 1).length,
  noScreenshotContract: real.filter((r) => r.expectedScreenshots < 1 && r.shotCalls < 1).length,
  withSkipPaths: real.filter((r) => r.skipTest + r.skipRow > 0).length,
  unpassedOrNoEvidence: real.filter((r) => r.latestStatus !== 'passed' || r.steps < 1 || r.shots < 1 || r.hardAssertions < 1).length,
};
const outDir = path.join(ROOT, 'docs/tmp/test'); fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'gap-fullscan-report.json'), JSON.stringify({ summary, rows }, null, 2));
const md = [
  '# 全量脚本校验点/截图/skip 扫描报告', '', `- 生成时间: ${summary.at}`, `- 全部 spec: ${summary.totalSpecs}（stub ${summary.stubbed}，维护中 ${summary.maintained}）`,
  `- 通过且含硬断言/steps/shots 证据: ${summary.passedWithEvidence}`, `- 未通过: ${summary.unpassed}`, `- 无硬断言: ${summary.noHardAssertion}`, `- 无截图合同: ${summary.noScreenshotContract}`, `- 含 skip 路径: ${summary.withSkipPaths}`, `- 未通过或无证据需整改: ${summary.unpassedOrNoEvidence}`, '',
  '## 需整改清单（按优先级：未通过/缺证据在前）', '',
  '| 用例 | 最新状态 | 硬断言 | 截图合同/调用 | 最新 steps/shots | skip路径 | 违规 | 最近run |', '|---|---|---:|---:|---:|---:|---|---|',
  ...real.filter((r) => r.violations.some((v) => !v.startsWith('skip-paths')))
    .sort((a, b) => (a.latestStatus === 'passed' ? 1 : 0) - (b.latestStatus === 'passed' ? 1 : 0) || a.id.localeCompare(b.id))
    .map((r) => `| ${r.id} | ${r.latestStatus} | ${r.hardAssertions} | ${r.expectedScreenshots}/${r.shotCalls} | ${r.steps}/${r.shots} | ${r.skipTest + r.skipRow} | ${r.violations.join(', ')} | ${r.latestRunId || '-'} |`),
  '',
  '## 含 skip 路径（禁止以 skip 落地，需 GM/travel/TP 构造环境后真实执行）', '',
  real.filter((r) => r.skipTest + r.skipRow > 0).map((r) => `${r.id}(skip=${r.skipTest + r.skipRow})`).join(', '), '',
].join('\n');
fs.writeFileSync(path.join(outDir, 'gap-fullscan-report.md'), md);
console.log(JSON.stringify(summary, null, 2));
const top = real.filter((r) => r.violations.some((v) => !v.startsWith('skip-paths'))).slice(0, 30).map((r) => `${r.id}:${r.latestStatus} hard=${r.hardAssertions} shot=${r.expectedScreenshots}/${r.shotCalls} ev=${r.steps}/${r.shots} skip=${r.skipTest + r.skipRow}`);
console.log('top violations:/n' + top.join('\n'));
