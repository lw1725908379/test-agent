/*
 * RN-069 Android: 据点/区域收税与五层权力进度.
 *
 * Source: PC test/specs/ROW-294.spec.mjs（领地/权力最近旁证）.
 * Product: pyramid.ts:41-46 playerTier 五层 drifter/resident/settlement owner/
 * district lord/Shadow Governor；:105-113 collectSettlementTax 在税车旁生成现金;
 * ui-mobile/panels/pyramid.ts TIER_IDS + tierNext 下一级条件.
 * 无据点/无税款时权力面板仍须读到五层，收税步 fail-closed.
 * `result.frontendDisplay` comes from assert.json via runGangCase/buildContractDisplay.
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gangCaseConfig} from '../flows/gang-cases.mjs';
import {runGangCase} from '../flows/gang-case.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-069.assert.json'), 'utf8'));

test('RN-069 验证据点收税与权力层级', async ({}, info) => {
  test.setTimeout(900_000);
  await runGangCase(info, gangCaseConfig('RN-069', DOC));
});
