/**
 * Offline cross-case contract gate for all Android assert.json files.
 *
 * Purpose: after fixing one case, verify ALL 35 contracts still agree with
 * their spec, the runner catalog, and the frontend-display rules, so a local
 * fix cannot silently break another case ("前面修好后面又阻塞"). Read-only:
 * no device, adb, network or writes. Violations are fail-closed with codes.
 */
import {readFileSync, readdirSync, existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(androidRoot, '..');
const chinese = s => typeof s === 'string' && (s.match(/[一-龥]/g) ?? []).length >= 2;
/** Historical, source-verified exceptions; never silently ignored. */
export const KNOWN_EXCEPTIONS = Object.freeze([
  {code: 'assertion-kind', where: 'ROW-012-014', detail: 'A1', reason: '序章串联合同历史 info/soft 断言，非本轮回归引入'},
  {code: 'assertion-kind', where: 'ROW-012-014', detail: 'A2', reason: '序章串联合同历史 info/soft 断言'},
  {code: 'assertion-kind', where: 'ROW-012-014', detail: 'A4', reason: '序章串联合同历史 info/soft 断言'},
  {code: 'assertion-kind', where: 'ROW-012-014', detail: 'A8', reason: '序章串联合同历史 info/soft 断言'},
  {code: 'catalog-entry-missing', where: 'ROW-019', reason: '火烈鸟礁阶段 spec 有意不进平台目录，避免与 RN-019..024 撞号（40 spec / 34 登记）'},
  {code: 'catalog-entry-missing', where: 'ROW-020', reason: '火烈鸟礁阶段 spec（远程跑测通过，原样集成不与 RN-020 撞号）'},
  {code: 'catalog-entry-missing', where: 'ROW-021', reason: '火烈鸟礁阶段 spec（远程跑测通过，原样集成不与 RN-021 撞号）'},
  {code: 'catalog-entry-missing', where: 'ROW-022', reason: '火烈鸟礁阶段 spec（远程跑测通过，原样集成不与 RN-022 撞号）'},
  {code: 'catalog-entry-missing', where: 'ROW-023', reason: '火烈鸟礁阶段 spec（远程跑测通过，原样集成不与 RN-023 撞号）'},
  {code: 'catalog-entry-missing', where: 'ROW-024', reason: '火烈鸟礁阶段 spec（远程跑测通过，原样集成不与 RN-024 撞号）'},
  ...['A1', 'A2', 'A3', 'A4'].map(detail => ({code: 'assertion-evidence', where: 'ROW-022', detail, reason: '远程跑测通过合同，证据写在 research.productSources，原样集成不改 assert'})),
  ...['A1', 'A2', 'A3', 'A4'].map(detail => ({code: 'assertion-evidence', where: 'ROW-023', detail, reason: '远程跑测通过合同，证据写在 research.productSources，原样集成不改 assert'})),
  ...['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10', 'A11', 'A12'].map(detail => ({code: 'assertion-evidence', where: 'ROW-024', detail, reason: '远程跑测通过合同，证据写在 research.productSources，原样集成不改 assert'})),
]);
const isKnown = v => KNOWN_EXCEPTIONS.some(k => k.code === v.code && k.where === v.where && (k.detail ?? null) === (v.detail ?? null));

/** Evaluate one contract plus its spec/catalog context. */
export function evaluateCaseContract({doc, specSource, catalogRow, root = repoRoot} = {}) {
  const where = doc?.caseId ?? 'unknown';
  const out = [];
  const fail = (code, detail) => out.push({code, where, detail});
  if (doc?.schemaVersion !== 1) fail('contract-schema', 'schemaVersion');
  if (typeof doc?.caseId !== 'string' || !/^(?:ROW|RN)-[\d-]+$/.test(doc.caseId)) fail('contract-case-id', String(doc?.caseId));
  if (doc?.spec !== `${doc?.caseId}.spec.mjs`) fail('contract-spec-name', String(doc?.spec));
  if (typeof doc?.sourceSpec !== 'string' || !/^test\/specs\/ROW-[\d-]+\.spec\.mjs$/.test(doc.sourceSpec))
    fail('contract-source-spec', String(doc?.sourceSpec));
  else if (!existsSync(path.join(root, doc.sourceSpec))) fail('source-spec-missing', doc.sourceSpec);
  if (!Array.isArray(doc?.expected) || !doc.expected.length) fail('contract-expected-empty', 'expected');
  const assertions = Array.isArray(doc?.assertions) ? doc.assertions : [];
  if (!assertions.length) fail('contract-assertions-empty', 'assertions');
  const ids = new Set();
  for (const a of assertions) {
    if (typeof a?.id !== 'string' || ids.has(a.id)) fail('assertion-id', String(a?.id));
    ids.add(a?.id);
    if (a?.kind !== 'hard') fail('assertion-kind', String(a?.id));
    if (typeof a?.oracle !== 'string' || !a.oracle.trim()) fail('assertion-oracle', String(a?.id));
    if (typeof a?.evidence !== 'string' || !a.evidence.trim()) fail('assertion-evidence', String(a?.id));
    if (typeof a?.op !== 'string' || !a.op) fail('assertion-op', String(a?.id));
  }
  const display = doc?.frontendDisplay;
  if (display?.schemaVersion !== 1) fail('display-schema', 'frontendDisplay');
  const steps = Array.isArray(display?.steps) ? display.steps : [];
  const shots = Array.isArray(display?.shots) ? display.shots : [];
  if (!steps.length) fail('display-steps-empty', 'steps');
  if (!shots.length) fail('display-shots-empty', 'shots');
  const names = new Set(), labels = new Set();
  for (const s of steps) {
    if (!chinese(s?.name)) fail('display-step-name', String(s?.name));
    if (names.has(s?.name)) fail('display-step-duplicate', String(s?.name));
    names.add(s?.name);
  }
  for (const s of shots) {
    if (!chinese(s?.label)) fail('display-shot-label', String(s?.label));
    if (labels.has(s?.label)) fail('display-shot-label-duplicate', String(s?.label));
    labels.add(s?.label);
    if (s?.label === s?.name) fail('display-shot-label-equals-name', String(s?.label));
    for (const [key, allowed] of Object.entries(s?.requires ?? {})) {
      if (!(typeof allowed === 'string' || Array.isArray(allowed))) fail('display-requires-shape', key);
      // Driver-based specs keep gates in the registry, not in the spec source.
      if (specSource?.includes('GATE_EXPECTATIONS') && !new RegExp(`\\b${key}\\s*:`).test(specSource))
        fail('display-requires-unknown-gate', key);
    }
  }
  if (catalogRow) {
    if (catalogRow.spec !== `android/specs/${doc?.spec}`) fail('catalog-spec-mismatch', String(catalogRow.spec));
    if (catalogRow.sourceSpec !== doc?.sourceSpec) fail('catalog-source-mismatch', String(catalogRow.sourceSpec));
  }
  if (specSource && !specSource.includes('frontendDisplay')) fail('spec-frontend-display-unwired', 'spec source');
  return out;
}

/** Evaluate the whole specs tree against the runner catalog. */
export function evaluateAllContracts({root = androidRoot, repo = repoRoot} = {}) {
  const dir = path.join(root, 'specs');
  const files = readdirSync(dir).filter(f => /\.assert\.json$/.test(f)).sort();
  let catalog = [];
  try { catalog = JSON.parse(readFileSync(path.join(root, 'runner', 'cases.json'), 'utf8')).cases; } catch { /* checked below */ }
  const violations = [];
  for (const file of files) {
    let doc = null;
    try { doc = JSON.parse(readFileSync(path.join(dir, file), 'utf8')); } catch { violations.push({code: 'contract-unreadable', where: file}); continue; }
    const specFile = path.join(dir, `${doc.caseId}.spec.mjs`);
    const specSource = existsSync(specFile) ? readFileSync(specFile, 'utf8') : '';
    if (!specSource) violations.push({code: 'spec-missing', where: doc.caseId, detail: file});
    violations.push(...evaluateCaseContract({doc, specSource,
      catalogRow: catalog.find(c => c.caseId === doc.caseId), root: repo}));
    if (!catalog.some(c => c.caseId === doc.caseId)) violations.push({code: 'catalog-entry-missing', where: doc.caseId});
  }
  const known = violations.filter(isKnown);
  const active = violations.filter(v => !isKnown(v));
  return {ok: active.length === 0, contracts: files.length, catalog: catalog.length,
    violations: active, knownExceptions: known};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = evaluateAllContracts();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}
