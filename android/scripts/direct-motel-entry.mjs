#!/usr/bin/env node
/**
 * Interface-only quick entry into 火烈鸟礁 (motel) — CLI wrapper.
 *
 * The reusable entry chain lives in `flows/direct-motel.mjs` (`enterMotelDirectly`).
 * This CLI only owns: exclusive lease, shell-foreground gate, account/device
 * config, Unity handoff + QA wait, and result.json persistence. specs should
 * call the flow directly inside their own fixture instead of spawning this CLI.
 *
 * 使用前提 (see flows/direct-motel.mjs header for the full list):
 *  - exclusive lease; shell Activity foreground (not Unity). To reach shell:
 *    `am force-stop <pkg>` then `am start --activity-clear-task <pkg>/...MainActivity`.
 *  - target realm exists in world.list; epoch is taken from world.list (authoritative).
 *  - no UI taps; wipeReport is suppressed by prepareVerdictReceipt.
 *
 * Usage: node scripts/direct-motel-entry.mjs --confirm-run [--realm-id 5] [--run-id <id>]
 *        [--reset-lenny]   # prepend Admin RESET_LENNY (realm/authoritative epoch) and verify guide oracle
 */
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {loadEffectiveConfig} from '../framework/device-config.mjs';
import {acquireLease} from '../framework/lease.mjs';
import {readForegroundActivity} from '../framework/session-bootstrap.mjs';
import {connectShell} from '../device/app.mjs';
import {readQaSnapshot} from '../device/qa-diag.mjs';
import {androidAdminCredentialsFromSecrets, createAndroidAdminClient} from '../device/admin-api.mjs';
import {readAccountConfig, verifyBackend, ensureAuthenticatedViaApi} from '../flows/account.mjs';
import {enterMotelDirectly, normalizeRealmFromShell} from '../flows/direct-motel.mjs';
import {resetLennyViaAdmin, verifyLennyResetReadback} from '../flows/reset-lenny.mjs';
import {evaluateMotelStart, MOTEL_LOC_ID} from '../flows/lenny-start.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, '..', '..');
const args = process.argv.slice(2);
const get = n => { const i = args.indexOf(n); return i >= 0 ? args[i+1] : args.find(a => a.startsWith(n+'='))?.slice(n.length+1); };
const confirm = args.includes('--confirm-run');
const resetLenny = args.includes('--reset-lenny');
const realmId = get('--realm-id') || '5';
const runId = get('--run-id') || `direct-motel-${Date.now()}`;
if (!confirm) { console.error('requires --confirm-run'); process.exit(2); }
if (!/^[a-z0-9-]{1,80}$/.test(runId) || !/^[A-Za-z0-9_-]{1,40}$/.test(realmId))
  throw new Error('arguments-invalid');

const cfg = loadEffectiveConfig().config;
const adb = cfg.adbPath, serial = cfg.serial, packageName = cfg.packageName;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const report = {runId, realmId, resetLenny, status:'env-block', reason:'incomplete',
  gates:{shell:'pending',reset:'pending',entry:'pending',handoff:'pending',start:'pending',guide:'pending'}};
let lease = null, app = null, admin = null;
try {
  lease = await acquireLease(path.join(root,'.secrets','android-exclusive.lease'), {runId});
  const fg = readForegroundActivity({adb,serial,packageName});
  report.foregroundBefore = fg;
  if (fg !== 'shell') throw new Error('env-block: shell-not-foreground');
  report.gates.shell = 'verified';

  const account = await readAccountConfig({scope:'android-exclusive',exclusiveAccount:true});
  report.accountTag = `sha256:${createHash('sha256').update(account.openid).digest('hex').slice(0,12)}`;
  app = await connectShell({adb,serial,packageName});

  let resetResult = null;
  if (resetLenny) {
    await verifyBackend(app);
    await ensureAuthenticatedViaApi(app, account);
    // Authoritative epoch from world.list (NOT sentence.epoch) — server RESET_LENNY
    // patches scene_accounts at exactly this realm/epoch.
    const pre = await normalizeRealmFromShell(app, account, {targetRealm:realmId});
    const preEpoch = Number(pre?.epoch) || 0;
    if (!pre?.ok || !preEpoch) throw new Error('env-block: authoritative-epoch-unavailable-before-reset');
    report.preResetRealm = pre;
    const creds = await androidAdminCredentialsFromSecrets(root);
    if (!creds) throw new Error('env-block: admin-credentials-unavailable');
    admin = createAndroidAdminClient({base:creds.base, username:creds.username, password:creds.password});
    const login = await admin.login();
    if (!login.ok) throw new Error('env-block: admin-login-failed');
    resetResult = await resetLennyViaAdmin({admin, account, realmId, cycleEpoch:preEpoch});
    report.reset = resetResult;
    report.gates.reset = resetResult.ok ? 'verified' : 'failed';
    if (!resetResult.ok) throw new Error(resetResult.reason);
  }

  const entry = await enterMotelDirectly({app, account, targetRealm:realmId});
  report.entry = entry;
  report.gates.entry = entry.ok ? 'verified' : 'failed';
  if (!entry.ok) throw new Error(entry.reason);
  const resumeEpoch = entry.epoch;
  await app.close(); app = null;

  let handoff = false;
  for (let i=0;i<90 && !handoff;i++){ await sleep(1000); handoff = readForegroundActivity({adb,serial,packageName})==='unity'; }
  report.handoff = handoff;
  report.gates.handoff = handoff ? 'verified' : 'failed';
  if (!handoff) throw new Error('env-block: unity-handoff-not-observed');

  let qa = null;
  for (let i=0;i<120;i++){
    const s = await readQaSnapshot({adb,serial}).catch(()=>null);
    if (s?.status?.ok===true && s.status.scene?.locId===MOTEL_LOC_ID){ qa=s.status; break; }
    await sleep(1000);
  }
  report.start = evaluateMotelStart(qa, {realmId, cycleEpoch:resumeEpoch});
  report.qa = qa ? {loc:qa.scene?.locId, realmScene:qa.connection?.realmScene, realmId:qa.connection?.realmId,
    player:qa.player&&{x:qa.player.x,y:qa.player.y,z:qa.player.z,inVehicle:qa.player.inVehicle},
    guideDone:qa.guide?.done ?? null} : null;
  report.gates.start = report.start.ok ? 'verified' : 'failed';
  if (!report.start.ok) throw new Error(`data-precondition: motel-start-${report.start.reasons[0]}`);

  if (resetLenny) {
    report.guide = verifyLennyResetReadback({resetResult, qaStatus:qa});
    report.gates.guide = report.guide.status === 'verified' ? 'verified' : report.guide.status;
    // Guide oracle is part of the RESET_LENNY contract: do not claim passed when
    // the QA package does not expose guide.done, or when lenny_talk survived.
    if (!report.guide.ok) {
      report.status = report.guide.status;
      report.reason = `guide-readback-${report.guide.reasons.join(',')}`;
      throw new Error(`${report.status}: ${report.reason}`);
    }
  }
  report.status = 'passed';
  report.reason = resetLenny ? 'reset-lenny-motel-start-verified' : 'interface-direct-motel-entry-verified';
} catch (e) {
  const m = String(e?.message||e);
  const cat = /^(env-block|data-precondition|oracle-invalid|input-invalid|needs-human|biz-fail):/.exec(m)?.[1];
  report.status = cat ?? 'failed'; report.reason = m; report.error = m.slice(0,240);
} finally {
  if (app) try { await app.close(); } catch {}
  if (admin) try { await admin.close(); } catch {}
  if (lease) try { await lease.release(); } catch {}
  const {mkdir,writeFile} = await import('node:fs/promises');
  const outDir = path.join(root,'android','.reports','runs',runId);
  await mkdir(outDir,{recursive:true});
  await writeFile(path.join(outDir,'result.json'), JSON.stringify(report,null,2)+'\n','utf8');
  console.log(JSON.stringify({status:report.status, reason:report.reason, epoch:report.entry?.epoch ?? null,
    loc:report.qa?.loc ?? null, resultPath:path.relative(root,path.join(outDir,'result.json'))}));
}
