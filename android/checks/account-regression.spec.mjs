/*
 * Existing-account fixture regression smoke check (checks layer). Uses the
 * readyAccount fixture across two serial iterations to confirm a pre-existing
 * account/character is reused, attaching its state as evidence. No login or
 * device flow is driven here; a pass validates fixture reuse, not story progress.
 */
import { test, expect } from '../fixtures.mjs';

test.describe.configure({mode:'serial'});
for (const iteration of [1, 2]) {
  test(`existing account fixture iteration ${iteration}`, async ({readyAccount}, info) => {
    const result={auth:readyAccount.auth, character:readyAccount.character, profile:readyAccount.profile};
    await info.attach('account-state', {body:JSON.stringify(result),contentType:'application/json'});
    expect(['reused','signed-in','signed-in-api']).toContain(result.auth);
    expect(result.character).toBe('reused');
    expect(result.profile.hasName).toBe(true);
  });
}
