/*
 * RN-067 Android: 帮派战场入场资格与结算（3v3/6v6/12v12）.
 *
 * Source: PC test/specs/ROW-295.spec.mjs.
 * Product: wars.ts WAR_SIZE [0,3,6,12] WAR_PRIZE [0,250k,500k,900k];
 * warEntryStatus :37-57 要求入围、平民、未组队、参战权限.
 * 无实时入围战场时打开 conflicts 后 fail-closed，不编造结算.
 * `result.frontendDisplay` comes from assert.json via runGangCase/buildContractDisplay.
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gangCaseConfig} from '../flows/gang-cases.mjs';
import {runGangCase} from '../flows/gang-case.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-067.assert.json'), 'utf8'));

test('RN-067 验证帮派战场入场资格与结算', async ({}, info) => {
  test.setTimeout(900_000);
  await runGangCase(info, gangCaseConfig('RN-067', DOC));
});
