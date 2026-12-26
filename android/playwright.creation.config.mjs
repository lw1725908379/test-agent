/**
 * Playwright config for the Android creation-regression checks (`checks/creation-regression.spec.mjs`).
 * Run range: local/offline regression only, single worker, no retries, 120s timeout; reports and
 *   artifacts go to a fixed `.reports/creation-regression/` directory (no run-id override).
 * Evidence: trace/screenshot/video are off to avoid capturing credential-bearing screens.
 */
import {defineConfig} from '@playwright/test';
export default defineConfig({
  testDir:'./checks',testMatch:'creation-regression.spec.mjs',workers:1,retries:0,timeout:120000,
  outputDir:'./.reports/creation-regression/artifacts',
  reporter:[['list'],['json',{outputFile:'./.reports/creation-regression/report.json'}]],
  use:{trace:'off',screenshot:'off',video:'off'},
});
