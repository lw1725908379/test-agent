/*
 * RN-065 Android: 商户竞标冻结、前两名入围开战、未入围退款.
 *
 * Source: PC test/specs/ROW-294.spec.mjs.
 * Product: bidding.ts:13-28 placeBid freezeBid; :19-21 minMembersToBid=3;
 * :68-80 matchBids 前两名生成 war; :51-61 withdrawBid refundFrozenBid.
 * 单账号无法构造 3 成员，禁止推进共享世界时钟。成员不足时执行面板与出价尝试后
 * data-precondition fail-closed，不 skip 当 passed。
 * `result.frontendDisplay` comes from assert.json via runGangCase/buildContractDisplay.
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gangCaseConfig} from '../flows/gang-cases.mjs';
import {runGangCase} from '../flows/gang-case.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-065.assert.json'), 'utf8'));

test('RN-065 验证帮派竞标商户并入围开战', async ({}, info) => {
  test.setTimeout(900_000);
  await runGangCase(info, gangCaseConfig('RN-065', DOC));
});
