#!/usr/bin/env node
/**
 * Purpose: unattended, repeatable Android smoke batch orchestrator. Mirrors the
 * PC `test/scripts/run-all-groups.mjs` practice: one precondition pass, a
 * globalSetup-free group config, dependency-ordered groups, one run id per
 * group, archived reports and an honest summary/exit code.
 * Layer: orchestration CLI; owns only `.reports/batches/<batch>` logs/summary.
 * It never implements product actions: all gates, preconditions and specs are
 * existing module entry points (`scripts/rn.mjs`, `framework/session-bootstrap.mjs`,
 * `specs/*.spec.mjs`). Device/account resources (lease, forward) are owned by
 * each spec; this script only checks the baseline and never deletes foreign ones.
 * I/O & side effects: reads config/cases/specs/reports; spawns Node children;
 * writes batch logs and summary. `--plan`/`--verify` are offline.
 * Usage: node android/scripts/run-smoke-batch.mjs --confirm-run [--batch=<id>]
 *        [--only=P,B] [--skip-preflight] [--strict] [--settle-ms=5000]
 *        node android/scripts/run-smoke-batch.mjs --plan | --verify
 * Exit: 0 all passed; 1 any business failure (or skipped with --strict);
 *       2 environment/orchestration error. Credentials are never printed.
 */
import {spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, appendFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadEffectiveConfig, configToEnv} from '../framework/device-config.mjs';

const ANDROID_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.dirname(ANDROID_ROOT);
const CLI = path.join(ANDROID_ROOT, 'node_modules', '@playwright', 'test', 'cli.js');
const CASES = path.join(ANDROID_ROOT, 'runner', 'cases.json');
const SPECS_DIR = path.join(ANDROID_ROOT, 'specs');
const BATCH_ROOT = path.join(ANDROID_ROOT, '.reports', 'batches');
const LEASE = path.join(REPO_ROOT, '.secrets', 'android-exclusive.lease');
const NODE = process.execPath;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Parse the small CLI contract; unknown flags fail closed before any I/O. */
function parseArgs(argv) {
  const out = {confirm: false, plan: false, verify: false, skipPreflight: false,
    strict: false, settleMs: 10000, batch: null, only: []};
  for (const a of argv) {
    if (a === '--confirm-run') out.confirm = true;
    else if (a === '--plan' || a === '--dry') out.plan = true;
    else if (a === '--verify') out.verify = true;
    else if (a === '--skip-preflight') out.skipPreflight = true;
    else if (a === '--strict') out.strict = true;
    else if (a.startsWith('--batch=')) out.batch = a.slice(8);
    else if (a.startsWith('--only=')) out.only = a.slice(7).split(',').filter(Boolean);
    else if (a.startsWith('--settle-ms=')) out.settleMs = Number(a.slice(12));
    else throw new Error(`unknown-option: ${a}`);
  }
  if (!out.batch) out.batch = `batch-${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12)}`;
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(out.batch)) throw new Error('invalid-batch-id');
  if (!Number.isFinite(out.settleMs) || out.settleMs < 0 || out.settleMs > 60000) throw new Error('invalid-settle-ms');
  return out;
}

/** Build dependency-ordered groups from `runner/cases.json` + every spec file. */
function loadGroups() {
  const specFiles = readdirSync(SPECS_DIR).filter(f => f.endsWith('.spec.mjs')).sort();
  const ids = specFiles.map(f => f.slice(0, -9));
  const cases = JSON.parse(readFileSync(CASES, 'utf8')).cases;
  const sceneOf = new Map(cases.map(c => [c.caseId, c.scene]));
  const moduleOf = new Map(cases.map(c => [c.caseId, String(c.module ?? '')]));
  const prison = [], motel = [], roam = [], heist = [];
  for (const id of ids) {
    const scene = sceneOf.get(id) ?? 'roam';
    if (scene === 'prison') prison.push(id);
    else if (scene === 'motel') motel.push(id);
    else if (String(moduleOf.get(id) ?? '').startsWith('05')) heist.push(id);
    else roam.push(id);
  }
  return {specFiles, ids, groups: [
    {name: 'P', scene: 'prison', ids: prison},
    {name: 'B', scene: 'motel', ids: motel},
    {name: 'C', scene: 'roam', ids: roam},
    {name: 'A', scene: 'roam', ids: heist},
  ]};
}

/** Verify group coverage is exactly the spec set: no duplicates, no omissions. */
function coverage(groups, ids) {
  const seen = new Map();
  for (const g of groups) for (const id of g.ids) seen.set(id, (seen.get(id) ?? []).concat(g.name));
  return {
    duplicated: [...seen.entries()].filter(([, gs]) => gs.length > 1).map(([id, gs]) => ({id, groups: gs})),
    missing: ids.filter(id => !seen.has(id)),
    covered: seen.size,
    total: ids.length,
  };
}

/** Run one Node child, mirror its output to the console and append to the batch log. */
function runNode(args, env, {logFile = null, cwd = ANDROID_ROOT} = {}) {
  const r = spawnSync(NODE, args, {cwd, env: {...process.env, ...env}, encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024, windowsHide: true});
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (logFile) appendFileSync(logFile, `\n$ node ${args.join(' ')}\n${text}`);
  const tail = text.trim().split('\n').filter(Boolean).slice(-3).join(' | ');
  console.log(`[batch] ${args.slice(0, 2).join(' ')} exit=${r.status} ${tail.slice(0, 320)}`);
  return {status: r.status ?? 2, stdout: r.stdout ?? '', stderr: r.stderr ?? ''};
}

/** List current forwards for the authorized device as trimmed lines. */
function listForwards(adb, serial) {
  const r = spawnSync(adb, ['-s', serial, 'forward', '--list'], {encoding: 'utf8', windowsHide: true});
  return (r.stdout ?? '').trim().split('\n').filter(Boolean);
}

/** Release only forwards created after `baseline` (this batch's own spec resources). */
function cleanupForwards(adb, serial, baseline, logFile = null) {
  const added = listForwards(adb, serial).filter(x => !baseline.includes(x));
  for (const line of added) {
    const m = /^\S+\s+tcp:(\d+)\s/.exec(line);
    if (m) spawnSync(adb, ['-s', serial, 'forward', '--remove', `tcp:${m[1]}`], {encoding: 'utf8', windowsHide: true});
  }
  if (logFile && added.length) appendFileSync(logFile, `[batch] released own forwards: ${added.join(' | ')}\n`);
  return added;
}

/** One-time, read-only precondition pass before any group; returns failure labels. */
async function preconditions(args, env, logFile) {
  const failures = [];
  const stat = runNode(['tools/check-framework.mjs'], env, {logFile});
  if (stat.status !== 0) failures.push('static-gate');
  const doctor = runNode(['scripts/rn.mjs', 'doctor'], env, {logFile});
  if (doctor.status !== 0 || /\[!\]/.test(doctor.stdout)) failures.push('doctor');
  if (!args.skipPreflight) {
    const p = runNode(['scripts/rn.mjs', 'preflight', '--run-id', `${args.batch}-preflight`], env, {logFile});
    const line = p.stdout.trim().split('\n').filter(x => x.startsWith('{')).pop();
    let status = 'unparsed';
    try { status = JSON.parse(line).status; } catch { /* fail closed below */ }
    if (status !== 'observed') failures.push(`preflight:${status}`);
  }
  const fwd = spawnSync(env.RN_ANDROID_ADB, ['forward', '--list'], {encoding: 'utf8', windowsHide: true}).stdout ?? '';
  if (fwd.trim()) failures.push('forward-baseline-nonzero');
  if (existsSync(LEASE)) failures.push('lease-occupied');
  return failures;
}

/** Flatten a Playwright JSON report into one row per test with its last status. */
function summarize(reportFile) {
  let report;
  try { report = JSON.parse(readFileSync(reportFile, 'utf8')); } catch { return null; }
  const rows = [];
  const walk = node => {
    for (const s of node.suites ?? []) walk(s);
    for (const sp of node.specs ?? []) {
      for (const t of sp.tests ?? []) {
        const last = (t.results ?? []).at(-1) ?? null;
        rows.push({title: String(sp.title ?? '').slice(0, 80), status: last?.status ?? 'unknown',
          durationMs: last?.duration ?? 0,
          error: String(last?.error?.message ?? '').split('\n')[0].slice(0, 160)});
      }
    }
  };
  walk(report);
  return {stats: report.stats ?? {}, rows};
}

/** Persist the batch summary in JSON and a short Markdown table. */
function writeSummary(dir, summary) {
  writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  const md = [`# Android smoke ${summary.batch}`, '', '| 组 | 场景 | exit | passed | skipped | failed |', '|---|---|---|---|---|---|'];
  for (const g of summary.groups) md.push(`| ${g.name} | ${g.scene} | ${g.exit} | ${g.counts.passed} | ${g.counts.skipped} | ${g.counts.failed} |`);
  md.push('', `合计 ${summary.totals.specs} 条：passed ${summary.totals.passed} / skipped ${summary.totals.skipped} / failed ${summary.totals.failed}`);
  for (const r of summary.failed) md.push('', `- ${r.group} ${r.title}: ${r.error}`);
  writeFileSync(path.join(dir, 'summary.md'), md.join('\n') + '\n');
}

/** Orchestration entry: offline modes first, then gates, then groups, then summary. */
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const {specFiles, ids, groups} = loadGroups();
  const cov = coverage(groups, ids);
  const selected = args.only.length ? groups.filter(g => args.only.includes(g.name)) : groups;
  if (!selected.length) { console.log(JSON.stringify({ok: false, reason: 'no-group-selected'})); process.exitCode = 2; return; }

  if (args.plan || args.verify) {
    const plan = {ok: cov.duplicated.length === 0 && cov.missing.length === 0, batch: args.batch,
      order: selected.map(g => `${g.name}(${g.scene})`), coverage: cov,
      groups: selected.map(g => ({name: g.name, scene: g.scene, count: g.ids.length, ids: g.ids}))};
    if (args.verify) {
      const env = configToEnv(loadEffectiveConfig().config);
      plan.list = runNode([CLI, 'test', '--list', '--config=playwright.android.groups.config.mjs'], env).stdout
        .trim().split('\n').filter(Boolean).slice(-2).join(' | ');
    }
    console.log(JSON.stringify(plan, null, 2));
    process.exitCode = plan.ok ? 0 : 2;
    return;
  }
  if (!args.confirm) { console.log('需要 --confirm-run（无人值守会执行真实跑测）'); process.exitCode = 2; return; }
  if (!existsSync(CLI)) { console.log('找不到 Playwright CLI'); process.exitCode = 2; return; }

  const dir = path.join(BATCH_ROOT, args.batch);
  mkdirSync(dir, {recursive: true});
  const logFile = path.join(dir, 'batch.log');
  writeFileSync(logFile, `# Android smoke ${args.batch}\n`);
  const baseEnv = {...configToEnv(loadEffectiveConfig().config), RN_ANDROID_ACCOUNT_EXCLUSIVE: '1',
    RN_ANDROID_NO_LOCAL_PC_ACCOUNT: '1', RN_ANDROID_ENVIRONMENT_VERIFIED: '1', RN_ANDROID_ASSUME_FLAT_PLANE: '1'};

  const failures = await preconditions(args, baseEnv, logFile);
  if (failures.length) {
    const summary = {ok: false, batch: args.batch, stage: 'preconditions', failures, groups: [],
      totals: {specs: 0, passed: 0, skipped: 0, failed: 0}, failed: []};
    writeSummary(dir, summary);
    console.log(JSON.stringify({ok: false, stage: 'preconditions', failures, log: logFile}));
    process.exitCode = 2;
    return;
  }

  const groupRows = [], failedRows = [];
  for (const g of selected) {
    const before = [];
    cleanupForwards(baseEnv.RN_ANDROID_ADB, baseEnv.RN_ANDROID_SERIAL, before, logFile);
    const runId = `${args.batch}-${g.name.toLowerCase()}`;
    const specArgs = g.ids.map(id => `specs/${id}.spec.mjs`);
    const env = {...baseEnv, RN_ANDROID_RUN_ID: runId};
    const r = runNode([CLI, 'test', '--config=playwright.android.groups.config.mjs', ...specArgs], env,
      {logFile: path.join(dir, `${g.name}.log`)});
    const sum = summarize(path.join(ANDROID_ROOT, '.reports', 'runs', runId, 'report.json'));
    const rows = sum?.rows ?? [];
    const counts = {total: rows.length,
      passed: rows.filter(x => x.status === 'passed').length,
      skipped: rows.filter(x => x.status === 'skipped').length,
      failed: rows.filter(x => !['passed', 'skipped'].includes(x.status)).length};
    if (r.status !== 0 && counts.failed === 0) counts.failed = g.ids.length;
    for (const row of rows.filter(x => !['passed', 'skipped'].includes(x.status))) failedRows.push({group: g.name, ...row});
    groupRows.push({name: g.name, scene: g.scene, exit: r.status, runId, counts});
    cleanupForwards(baseEnv.RN_ANDROID_ADB, baseEnv.RN_ANDROID_SERIAL, before, logFile);
    console.log(`[batch] ${g.name} exit=${r.status} passed=${counts.passed} skipped=${counts.skipped} failed=${counts.failed}`);
    await delay(args.settleMs);
  }

  const totals = {specs: groupRows.reduce((n, g) => n + g.counts.total, 0),
    passed: groupRows.reduce((n, g) => n + g.counts.passed, 0),
    skipped: groupRows.reduce((n, g) => n + g.counts.skipped, 0),
    failed: groupRows.reduce((n, g) => n + g.counts.failed, 0)};
  const strictFailed = args.strict && totals.skipped > 0;
  const summary = {ok: totals.failed === 0 && !strictFailed, batch: args.batch, strict: args.strict,
    finishedAt: new Date().toISOString(), groups: groupRows, totals, failed: failedRows,
    log: logFile};
  writeSummary(dir, summary);
  console.log(JSON.stringify({ok: summary.ok, batch: args.batch, totals, summary: path.join(dir, 'summary.json')}));
  process.exitCode = totals.failed || strictFailed ? 1 : 0;
}

await main();
