/**
 * Playwright config for the Android account-regression checks (`checks/account-regression.spec.mjs`).
 * Run range: local/offline regression only, single worker, no retries, 120s timeout;
 *   `RN_ANDROID_REGRESSION_ID` selects the `.reports/<id>` output/report directory (default
 *   `account-regression`, validated against `a-z0-9-`). Evidence: trace/screenshot/video are all off so
 *   no credential-bearing capture is produced.
 */
import { defineConfig } from '@playwright/test';
const runId=process.env.RN_ANDROID_REGRESSION_ID || 'account-regression';
if (!/^[a-z0-9-]+$/.test(runId)) throw new Error('invalid regression id');
const output=`./.reports/${runId}`;
export default defineConfig({
  testDir:'./checks', testMatch:'account-regression.spec.mjs', workers:1, retries:0,
  timeout:120000, outputDir:`${output}/artifacts`,
  reporter:[['list'],['json',{outputFile:`${output}/report.json`}]],
  use:{trace:'off',screenshot:'off',video:'off'},
});
