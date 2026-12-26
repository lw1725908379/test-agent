/*
 * RN-052 Android economy case: 验证以物易物与商店购买.
 *
 * Source mapping: PC test/specs/ROW-021.spec.mjs (see assert.json frontendDisplay.basis).
 * Product evidence: game/src/core/systems/economy/barter.ts:130-198 canBarter/doBarter；shops.ts:285-333 buyFromShop 检查顺序；game/src/platform/qaReadonlyDiag.ts:537-552 market 卡片投影.
 * Oracle: device/product-state.mjs PlayerState cash + QA /__qa/ui market.cards 语义报价；产物入包未由 QA 投影，合同保留该限制; QA /__qa/status|ui|entities do not project wallet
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
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-052.assert.json'), 'utf8'));

test('RN-052 验证以物易物与商店购买', async ({}, info) => {
  test.setTimeout(900_000);
  await runEconomyCase(info, economyCaseConfig('RN-052', DOC));
});
