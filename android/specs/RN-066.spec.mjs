/*
 * RN-066 Android: 花费 $5,500 创建帮派；创建者为领袖；成员上限 100.
 *
 * Source: PC test/specs/ROW-293.spec.mjs / ROW-317.spec.mjs (foundGang).
 * Product: game/src/core/systems/gangs/management.ts:246-256 foundGang;
 * game/src/core/data/gang.ts GANG_FOUND_COST/CAPACITY from realm-economy-rules.json
 * (foundCost 5500, capacity 100). Founder member rank leader.
 * Android: overlay OPEN_PANEL gang + gangs.foundGang after GM DEPOSIT setup.
 * Create is irreversible; if already in a gang, verify live  n/100 tile instead
 * of spending foundCost again. Debug-resume S1-S5. GM is wallet setup only.
 * `result.frontendDisplay` comes from assert.json via runGangCase/buildContractDisplay.
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gangCaseConfig} from '../flows/gang-cases.mjs';
import {runGangCase} from '../flows/gang-case.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-066.assert.json'), 'utf8'));

test('RN-066 验证创建帮派与成员上限', async ({}, info) => {
  test.setTimeout(900_000);
  await runGangCase(info, gangCaseConfig('RN-066', DOC));
});
