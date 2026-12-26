/**
 * Playwright config for the Android lumine-shadow smoke check (`checks/lumine-shadow-smoke.spec.mjs`).
 * Run range: explicitly identified smoke run only — `RN_ANDROID_RUN_ID` is required and validated
 *   (`a-z0-9-`); single worker, no retries, 60s timeout; artifacts/report under `.reports/runs/<id>`.
 * Evidence: trace/screenshot/video off to avoid credential-bearing capture.
 */
import {defineConfig} from '@playwright/test';

const id=process.env.RN_ANDROID_RUN_ID;
if (!/^[a-z0-9-]+$/.test(id??'')) throw new Error('explicit Android smoke run ID required');
const run=`./.reports/runs/${id}`;
export default defineConfig({
  testDir:'./checks',testMatch:'lumine-shadow-smoke.spec.mjs',workers:1,retries:0,timeout:60_000,
  outputDir:`${run}/artifacts`,reporter:[['list'],['json',{outputFile:`${run}/report.json`}]],
  use:{trace:'off',screenshot:'off',video:'off'},
});
