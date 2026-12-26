/*
 * RN-055 Android economy case: 验证主城银行柜员开户.
 *
 * Source mapping: PC test/specs/ROW-224.spec.mjs (see assert.json frontendDisplay.basis).
 * Product evidence: game/src/core/systems/economy/bank.ts:95-123 bankOpeningBlock/openBank；game/src/core/data/levelBlueprints.ts:489-497 开户费热读 5000；game/src/core/systems/playerWallet.ts:55-116.
 * Oracle: device/product-state.mjs PlayerState cash/deposit/bankOpen + QA /__qa/entities 运行时枚举 bank 交互点; QA /__qa/status|ui|entities do not project wallet
 * fields, so amount verdicts use the bounded PlayerState projection in
 * device/product-state.mjs and fail closed when the debug global is stripped.
 * Mobile input uses real touch interact rows plus whitelisted product commands
 * over the controlled overlay bridge; no DOM selector, class or translated
 * text is a business verdict.
 * Setup is GM-only and recorded in result.gmActions; identity/HP are restored
 * by the shared runtime; debug-resume boundaries are S1-S4.
 * `result.frontendDisplay` is derived from the Chinese steps/shots contract
 * by buildContractDisplay so the portal shows PC-shaped business steps.
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {economyCaseConfig} from '../flows/economy-cases.mjs';
import {runEconomyCase} from '../flows/economy-case.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-055.assert.json'), 'utf8'));

test('RN-055 验证主城银行柜员开户', async ({}, info) => {
  test.setTimeout(900_000);
  await runEconomyCase(info, economyCaseConfig('RN-055', DOC));
});
