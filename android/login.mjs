/**
 * Standalone CLI entry for the same account-authentication component used by `fixtures.mjs`.
 * Layer: thin script entry over `flows/account.mjs`; reads account config via `readAccountConfig` and
 *   runs `ensureAuthenticated` against one connected shell (`RN_ANDROID_ADB` / `RN_ANDROID_SERIAL`).
 * I/O & side effects: account credentials come from the shared config category only and are never printed;
 *   emits the flow result as one JSON line, or `{status:'blocked',reason:'env-block: ...'}` with exitCode 2.
 *   Owns and closes only its own shell connection in `finally`.
 */
import { connectShell } from './device/app.mjs';
import { readAccountConfig, ensureAuthenticated } from './flows/account.mjs';
let app;
try {
  const account=await readAccountConfig();
  app=await connectShell({adb:process.env.RN_ANDROID_ADB,serial:process.env.RN_ANDROID_SERIAL});
  const result=await ensureAuthenticated(app,account);
  console.log(JSON.stringify(result));
} catch (error) {
  const reason=String(error.message||'');
  console.log(JSON.stringify({status:'blocked',reason:reason.startsWith('env-block:') ? reason : 'env-block: operation failed'}));
  process.exitCode=2;
} finally {
  if(app) try { await app.close(); } catch { console.error('env-block: connection cleanup'); process.exitCode=2; }
}
