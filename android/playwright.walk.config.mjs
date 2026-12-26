/**
 * Playwright config for the Android walk-probe checks (`checks/walk-probe.spec.mjs`).
 * Run range: local single-worker probe, no retries, 100s timeout; `RN_ANDROID_RUN_ID` selects
 *   `.reports/runs/<id>` (default `walk-local`, validated `a-z0-9-`).
 * Evidence: trace/screenshot/video off; no credential-bearing capture is produced.
 */
import { defineConfig } from '@playwright/test';

const suffix = process.env.RN_ANDROID_RUN_ID || 'walk-local';
if (!/^[a-z0-9-]+$/.test(suffix)) throw new Error('invalid Android run id');
const dir = './.reports/runs/' + suffix;
export default defineConfig({
  testDir:'./checks',
  testMatch:'walk-probe.spec.mjs',
  timeout:100_000, workers:1, retries:0,
  outputDir:dir + '/artifacts',
  reporter:[['list'],['json',{outputFile:dir + '/report.json'}]],
  use:{trace:'off', screenshot:'off', video:'off'},
});
