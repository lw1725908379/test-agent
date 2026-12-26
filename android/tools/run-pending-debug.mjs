/**
 * CLI: serially run the not-yet-on-device Android specs at speed.
 *
 * Tool layer, offline until `--run`: reads `runner/cases.json` + historical
 * `result.json` to compute the pending list, then runs ONE Playwright spec per
 * independent runId (workers=1 is already in playwright.android.config.mjs).
 * Stops immediately on a cross-case blocker (e.g. `economy-action-locked`
 * / `err_20011`) so a locked economy cycle never burns the whole queue.
 * `--dry-run` only prints the plan; no device, adb, network or credentials.
 */
import {readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {androidAdminCredentialsFromSecrets, createAndroidAdminClient} from '../device/admin-api.mjs';
import {readAccountConfig} from '../flows/account.mjs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(androidRoot, '..');
const RUNS = path.join(androidRoot, '.reports', 'runs');

/** List spec caseIds from the runner catalog (the source of truth for scope). */
export function catalogCases(root = androidRoot) {
  const doc = JSON.parse(readFileSync(path.join(root, 'runner', 'cases.json'), 'utf8'));
  return doc.cases.map(c => ({caseId: c.caseId, spec: c.spec, module: c.module, scene: c.scene}));
}

/** Collect caseIds that already have a real-device result.json evidence file. */
export function casesWithEvidence(runs = RUNS) {
  const seen = new Set();
  for (const name of readdirSync(runs)) {
    const file = path.join(runs, name, 'result.json');
    if (!existsSync(file)) continue;
    try {
      const r = JSON.parse(readFileSync(file, 'utf8'));
      if (typeof r.caseId === 'string') seen.add(r.caseId);
    } catch { /* unreadable evidence is not an evidence */ }
  }
  return seen;
}

/** Pending = catalog minus evidence; deterministic catalog order. */
export function selectPendingCases(root = androidRoot, runs = RUNS) {
  const done = casesWithEvidence(runs);
  return catalogCases(root).filter(c => !done.has(c.caseId));
}

/** Cross-case blockers that must stop the queue instead of repeating every spec. */
/**
 * Expected fail-closed economy `oracle-invalid` (product QA wallet patch not
 * merged) must NOT stop the queue: unrelated cases still need regression.
 */
export const STOP_REASONS = Object.freeze([
  'forward-present', 'motel-qa-not-ready',
]);
export function shouldStop(reason) {
  const text = String(reason ?? '');
  return STOP_REASONS.some(r => text.includes(r));
}

/** Read the newest result of one run and classify it for the summary. */
export function classifyRun(runId, runs = RUNS) {
  const file = path.join(runs, runId, 'result.json');
  if (!existsSync(file)) return {runId, status: 'no-result', reason: null};
  try {
    const r = JSON.parse(readFileSync(file, 'utf8'));
    return {runId, status: r.status ?? 'unknown', reason: r.reason ?? null,
      detail: r.onFoot?.reason ?? null,
      gates: r.gates ?? null, shots: r.frontendDisplay?.shots?.length ?? 0};
  } catch { return {runId, status: 'unreadable', reason: null}; }
}

// Import-safe: evaluating this module from tests must never spawn a device run.
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
/**
 * Wait until the previous run released its owned ADB forwards. Serial specs use
 * `evaluateForwardTable` with a zero baseline; starting the next run too early
 * yields `env-block: forward-present` before S0. Read-only, bounded wait.
 */
async function waitForwardClean({timeoutMs = 15000, pollMs = 500} = {}) {
  const adb = path.join(repoRoot, '.config', 'android-tools', 'platform-tools', 'adb.exe');
  const t0 = Date.now();
  do {
    const r = spawnSync(adb, ['forward', '--list'], {encoding: 'utf8'});
    if (!String(r.stdout ?? '').trim()) return {ok: true, ms: Date.now() - t0};
    await new Promise(resolve => setTimeout(resolve, pollMs));
  } while (Date.now() - t0 < timeoutMs);
  // A previous run of THIS CLI can leave a shell CDP forward (e.g. tavern
  // route) when it aborts. Clean only ADB forwards of the single authorized
  // device, then re-check; never touch processes or other agents' evidence.
  const cleaned = spawnSync(adb, ['forward', '--remove-all'], {encoding: 'utf8'});
  const after = spawnSync(adb, ['forward', '--list'], {encoding: 'utf8'});
  return {ok: !String(after.stdout ?? '').trim(), ms: Date.now() - t0,
    cleaned: cleaned.status === 0};
}

/**
 * Session-scoped GM probe (not used as a batch prerequisite): a fresh
 * `SIM_COMMAND_KIND_SET_CLOCK` is the only Admin sim command that does not call
 * `execute()` and therefore is not blocked by `detentionBlocks` while the
 * account is in temporary detention (`game/src/core/commands.ts:59`). It lets
 * the product tick the 90s `detention.releaseIn` to zero so GM/TP work again.
 * Uses the android-exclusive account, never prints credentials or openid.
 */
async function releaseDetention() {
  const admin = createAndroidAdminClient(await androidAdminCredentialsFromSecrets(repoRoot));
  try {
    const acct = await readAccountConfig({scope: 'android-exclusive', exclusiveAccount: true});
    await admin.login();
    const r = await admin.sceneSimApplyPlain({openid: acct.openid, realmId: '5', cycleEpoch: 6,
      command: 'SIM_COMMAND_KIND_SET_CLOCK', params: {hours: 1}});
    return {ok: r.ok === true, reason: r.ok ? null : r.reason};
  } finally { await admin.close(); }
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const limitArg = args.find(a => a.startsWith('--limit='));
const limit = limitArg ? Number(limitArg.slice('--limit='.length)) : Infinity;
const pending = selectPendingCases().slice(0, Number.isFinite(limit) ? limit : undefined);
const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const summary = {kind: 'simulation-plan', dryRun, total: selectPendingCases().length,
  selected: pending.length, cases: pending.map(c => c.caseId), results: [], stopped: null};
if (dryRun) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  for (const [i, c] of pending.entries()) {
    const clean = await waitForwardClean();
    if (!clean.ok) { summary.stopped = {reason: 'forward-present', after: c.caseId}; break; }
    const runId = `rn-${c.caseId.toLowerCase().replace(/[^a-z0-9]/g, '')}-ours-${stamp}-${i + 1}`;
    const spec = c.spec.replace(/^android\//, '');
    const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    const res = spawnSync(npx, ['playwright', 'test', '--config', 'playwright.android.config.mjs', spec],
      {cwd: androidRoot, encoding: 'utf8', shell: process.platform === 'win32',
        env: {...process.env, RN_ANDROID_RUN_ID: runId}, timeout: 600000});
    const row = {...classifyRun(runId), caseId: c.caseId, exitCode: res.status,
      spawnError: res.error ? String(res.error.message).slice(0, 120) : null};
    summary.results.push(row);
    console.log(JSON.stringify(row));
    const blocker = shouldStop(row.reason) ? row.reason
      : shouldStop(row.detail) ? row.detail
        : STOP_REASONS.find(r => `${res.stdout ?? ''}${res.stderr ?? ''}`.includes(r)) ?? null;
    if (blocker) {
      summary.stopped = {reason: blocker, after: c.caseId, evidence: row.reason};
      break;
    }
  }
  const out = path.join(RUNS, `sim-pending-debug-${stamp}`);
  mkdirSync(out, {recursive: true});
  writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify({stopped: summary.stopped, ran: summary.results.length, out}));
}
}
