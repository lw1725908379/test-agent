/**
 * Playwright fixtures for RED NAME Android account tests: a worker-scoped shell connection plus a
 * `readyAccount` fixture that has completed authentication and character setup.
 * Layer: test-support module imported by specs; re-exports `expect` and an extended `test`.
 * I/O & side effects: `androidApp` connects via `connectShell` with `RN_ANDROID_ADB`/`SERIAL` and closes
 *   after the worker; `readyAccount` reads shared account config (credentials never printed) and calls
 *   `ensureAuthenticated`/`ensureCharacter`. It fails closed when trace, screenshot or video capture is
 *   enabled so credentials cannot be recorded into artifacts.
 */
import { test as base, expect } from '@playwright/test';
import { connectShell } from './device/app.mjs';
import { readAccountConfig, ensureAuthenticated, ensureCharacter } from './flows/account.mjs';

export { expect };
export const test = base.extend({
  androidNickname: ['AndroidQA021', {option:true}],
  /** Worker-scoped fixture: open one shell connection for the worker and always close it after `use`, so a test failure cannot leak the connection. */
  androidApp: [async ({}, use) => {
    const app=await connectShell({adb:process.env.RN_ANDROID_ADB,serial:process.env.RN_ANDROID_SERIAL});
    try { await use(app); } finally { await app.close(); }
  }, {scope:'worker'}],
  /** Per-test fixture: fail closed if any capture is enabled, then authenticate and ensure the named character (`androidNickname`), yielding `{auth, character, profile}` statuses to the test. */
  readyAccount: async ({androidApp, androidNickname}, use, testInfo) => {
    const capture=testInfo.project.use;
    if ([capture.trace,capture.screenshot,capture.video].some(v=>v && v!=='off')) throw new Error('env-block: credential capture must be disabled');
    const account=await readAccountConfig();
    const auth=await ensureAuthenticated(androidApp,account);
    const character=await ensureCharacter(androidApp,account,{nickname:androidNickname});
    await use({auth:auth.status,character:character.status,profile:character.profile});
  },
});
