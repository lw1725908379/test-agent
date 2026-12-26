/**
 * Core gate: no Android script may be modified without documented PC practice.
 *
 * Reason: repeated real-device failures came from guessing at the product
 * instead of reusing the PC implementation (e.g. teleporting while the product
 * is still loading; PC `test/flows/start.mjs#waitSceneReady` already solves
 * this). Evidence lives in `.reports/pc-practice/*.json`: each record binds a
 * topic and a set of verified PC-flow / experience / product-source citations
 * to the Android paths it authorizes.
 *
 * Layer: tool (offline). Read-only: no adb, device, network, credentials or
 * writes. `--static` is wired into `check:framework`; `--files` is the
 * pre-change admission check ("没有调研 PC 过往做法禁止修改").
 */
import {readFileSync, readdirSync, existsSync, statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(androidRoot, '..');
const EVIDENCE_DIR = path.join(androidRoot, '.reports', 'pc-practice');

/** Script trees whose changes require a PC-practice evidence record. */
export const CONTROLLED_PREFIXES = Object.freeze([
  'android/flows/', 'android/specs/', 'android/device/', 'android/tools/', 'android/sim/',
]);

/** Convert a simple glob (only `*` and `**` are supported) into a regex. */
export function globRe(glob) {
  const escaped = String(glob).replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\/\*\*\//g, '/\u0001').replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*').replace(/\u0001/g, '(?:.*/)?');
  return new RegExp('^' + escaped + '$');
}

/** Read all evidence records; malformed JSON fails closed as a violation. */
export function loadEvidence(dir = EVIDENCE_DIR) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(name => name.endsWith('.json')).map(name => {
    try { return {...JSON.parse(readFileSync(path.join(dir, name), 'utf8')), evidenceFile: name}; }
    catch (error) { return {malformed: true, evidenceFile: name, reason: String(error?.message ?? error).slice(0, 120)}; }
  });
}

/** Verify one citation resolves to an existing file and an in-range line. */
export function evaluateSource(source, root = repoRoot) {
  if (!source || typeof source !== 'object' || typeof source.path !== 'string'
      || !['pc-flow', 'experience', 'product'].includes(source.kind)
      || typeof source.note !== 'string' || !source.note.trim())
    return {ok: false, code: 'pc-practice-source-invalid'};
  const file = path.resolve(root, source.path);
  if (!existsSync(file) || !statSync(file).isFile()) return {ok: false, code: 'pc-practice-source-missing'};
  const lines = readFileSync(file, 'utf8').split(/\r?\n/).length;
  if (!Number.isInteger(source.line) || source.line < 1 || source.line > lines)
    return {ok: false, code: 'pc-practice-source-line-invalid'};
  return {ok: true, code: null};
}

/** Verify an evidence record itself (sources, kinds, appliesTo, topic). */
export function evaluateEvidence(record, {root = repoRoot, dir = EVIDENCE_DIR} = {}) {
  const where = record?.evidenceFile ? path.join('.reports/pc-practice', record.evidenceFile) : 'evidence';
  const out = [];
  const push = (code, detail) => out.push({code, where, detail});
  if (record?.malformed) { push('pc-practice-evidence-malformed', record.reason); return out; }
  if (typeof record?.id !== 'string' || !record.id || typeof record.topic !== 'string' || !record.topic.trim())
    push('pc-practice-evidence-invalid', 'id/topic required');
  if (!Array.isArray(record?.appliesTo) || !record.appliesTo.length
      || record.appliesTo.some(g => typeof g !== 'string'))
    push('pc-practice-applies-invalid', 'appliesTo globs required');
  const sources = Array.isArray(record?.sources) ? record.sources : [];
  for (const source of sources) {
    const v = evaluateSource(source, root);
    if (!v.ok) push(v.code, `${source?.kind ?? '?'}:${source?.path ?? '?'}:${source?.line ?? '?'}`);
  }
  const kinds = new Set(sources.map(s => s?.kind));
  if (!kinds.has('pc-flow')) push('pc-practice-source-incomplete', 'at least one pc-flow citation required');
  if (!kinds.has('experience') && !kinds.has('product'))
    push('pc-practice-source-incomplete', 'experience or product citation required');
  return out;
}

/** Admission verdict for a list of changed repo-relative files. */
export function evaluatePcPractice({changedFiles = [], evidence = [], root = repoRoot} = {}) {
  const violations = [];
  const controlled = changedFiles.map(f => String(f).replace(/\\/g, '/').replace(/^\.\//, ''))
    .filter(f => CONTROLLED_PREFIXES.some(prefix => f.startsWith(prefix)));
  for (const record of evidence) violations.push(...evaluateEvidence(record, {root}));
  const valid = evidence.filter(record => evaluateEvidence(record, {root}).length === 0);
  for (const file of controlled) {
    const matched = valid.filter(record => (record.appliesTo ?? []).some(glob => globRe(glob).test(file)));
    if (!matched.length) violations.push({code: 'pc-practice-missing', where: file,
      detail: '修改受控脚本前必须先调研 PC 过往做法并写入 .reports/pc-practice/*.json'});
  }
  return {ok: violations.length === 0, controlled, evidenceCount: evidence.length,
    validEvidence: valid.length, violations};
}

/** Static core-gate self-check: evidence valid, topic covered, gate still wired. */
export function evaluateStatic({root = repoRoot, dir = EVIDENCE_DIR} = {}) {
  const evidence = loadEvidence(dir);
  const report = evaluatePcPractice({changedFiles: [], evidence, root});
  const pkg = path.join(root, 'android', 'package.json');
  let wired = false;
  try { wired = JSON.parse(readFileSync(pkg, 'utf8')).scripts['check:framework']
    .includes('check-pc-practice.mjs --static'); } catch { wired = false; }
  if (!wired) report.violations.push({code: 'pc-practice-gate-unwired', where: 'android/package.json',
    detail: 'check:framework must run tools/check-pc-practice.mjs --static'});
  const coversLoading = evidence.some(r => /加载|loading|TP|teleport/i.test(r.topic ?? ''));
  if (!coversLoading) report.violations.push({code: 'pc-practice-loading-topic-missing', where: dir,
    detail: '至少需要一条覆盖「产品加载过程禁止 TP」的 PC 做法凭证'});
  report.ok = report.violations.length === 0;
  return report;
}

const args = process.argv.slice(2);
if (args.includes('--static')) {
  const report = evaluateStatic();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
} else if (args.includes('--files') || args.includes('--changed')) {
  const idx = args.findIndex(a => a === '--files');
  let files = idx >= 0 ? (args[idx + 1] ?? '').split(',').filter(Boolean) : [];
  if (args.includes('--changed')) {
    const {execFileSync} = await import('node:child_process');
    const raw = execFileSync('git', ['status', '--porcelain'], {cwd: repoRoot, encoding: 'utf8'});
    files = [...new Set([...files, ...raw.split(/\r?\n/).filter(Boolean).map(l => l.slice(3).trim())])];
  }
  const report = evaluatePcPractice({changedFiles: files, evidence: loadEvidence()});
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
} else {
  console.log(JSON.stringify({usage: 'node tools/check-pc-practice.mjs --static | --files a,b | --changed'}, null, 2));
}
