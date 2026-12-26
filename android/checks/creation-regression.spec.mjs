/*
 * Dedicated-account creation regression smoke check (checks layer). Uses the
 * readyAccount fixture to confirm the first iteration creates a character and
 * the second reuses it, serialized to avoid account races. Attaches a sanitized
 * account-state snapshot; no device or login flow is driven here, so a pass is a
 * fixture check, not a business-story pass.
 */
import {test,expect} from '../fixtures.mjs';

test.describe.configure({mode:'serial'});
for (const [iteration, expected] of [[1,'created'],[2,'reused']]) {
  test(`dedicated account creation iteration ${iteration}`,async({readyAccount},info)=>{
    const result={auth:readyAccount.auth,character:readyAccount.character,profile:readyAccount.profile};
    await info.attach('account-state',{body:JSON.stringify(result),contentType:'application/json'});
    expect(result.character).toBe(expected);
    expect(result.profile.hasName).toBe(true);
  });
}
