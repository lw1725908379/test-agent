/*
 * RN-068 Android: 帮库存入、待领收益领取、帮派频道发言.
 *
 * Source: PC test/specs/ROW-293.spec.mjs (deposit) + ROW-434.spec.mjs (clan chat).
 * Product: treasury.ts:13-25 depositGang 从个人存款单向转入 gang.bank，不可退回;
 * treasury.ts:32-69 claimGangCash 在已登记定居点税车生成现金堆，不是反向取款;
 * ui-mobile/panels/social.ts:701 party.chat channel=clan.
 * QA 不投影 gang.bank，存入用个人 deposit 差分；领取无 pending 时 fail-closed.
 * `result.frontendDisplay` comes from assert.json via runGangCase/buildContractDisplay.
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gangCaseConfig} from '../flows/gang-cases.mjs';
import {runGangCase} from '../flows/gang-case.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-068.assert.json'), 'utf8'));

test('RN-068 验证帮库存取与帮派频道聊天', async ({}, info) => {
  test.setTimeout(900_000);
  await runGangCase(info, gangCaseConfig('RN-068', DOC));
});
