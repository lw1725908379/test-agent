/**
 * Default Playwright config for the Android `specs/` suite (business specs, not `checks/` probes).
 * Run range: local Android run, all `*.spec.mjs` under `specs/`, single non-parallel worker, no retries,
 *   300s timeout; `RN_ANDROID_RUN_ID` selects `.reports/runs/<id>` (default `local`, validated `a-z0-9-`).
 * Framework precondition: `globalSetup` runs `framework/session-bootstrap.mjs` once per run to reuse the
 *   framework login/session cache (shell foreground) and writes `framework-login.json`; specs consume the
 *   verified session instead of owning login.
 * Evidence: trace/screenshot/video off; collection and artifacts stay under the Android reports tree.
 *   Android runs never use the PC runner.
 */
import { defineConfig } from '@playwright/test';
const runId=process.env.RN_ANDROID_RUN_ID || 'local';
if (!/^[a-z0-9-]+$/.test(runId)) throw new Error('invalid Android run id');
const run=`./.reports/runs/${runId}`;

// Separate collection and evidence; Android runs never use the PC runner.
export default defineConfig({
  globalSetup: './framework/session-bootstrap.mjs',
  testDir: './specs',
  testMatch: '**/*.spec.mjs',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 300_000,
  outputDir: `${run}/artifacts`,
  reporter: [['list'], ['json', {outputFile: `${run}/report.json`}]],
  use: {trace:'off', screenshot:'off', video:'off'},
});
