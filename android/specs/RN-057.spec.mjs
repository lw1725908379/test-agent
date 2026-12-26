/*
 * RN-057 Android economy case: 验证非平民不能办理柜面业务.
 *
 * Source mapping: PC test/specs/ROW-224.spec.mjs (see assert.json frontendDisplay.basis).
 * Product evidence: game/src/core/systems/economy/bankService.ts:7-56 bankTellerRefusal/allowedFactions；shared/dictionaries/service-blueprints.json:182-220 svc_bank_teller.
 * Oracle: QA /__qa/ui hudMenu.options[].blocked 语义 + device/product-state.mjs 钱包状态不变; QA /__qa/status|ui|entities do not project wallet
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
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-057.assert.json'), 'utf8'));

test('RN-057 验证非平民不能办理柜面业务', async ({}, info) => {
  test.setTimeout(900_000);
  await runEconomyCase(info, economyCaseConfig('RN-057', DOC));
});
