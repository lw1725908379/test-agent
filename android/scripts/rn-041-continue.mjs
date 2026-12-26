/**
 * Inspect the current RN-041 city checkpoint without navigation or input.
 * Run with `node scripts/rn-041-continue.mjs --probe`; uses the Android-only
 * local account configuration, owns one run directory, lease and two forwards.
 * The output contains only bounded scene/menu observations, never credentials.
 */
import {execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRun} from '../framework/run.mjs';
import {acquireLease} from '../framework/lease.mjs';
import {loadEffectiveConfig} from '../framework/device-config.mjs';
import {readAccountConfig} from '../flows/account.mjs';
import {bindWalkDevice} from '../device/walk-motion.mjs';
import {createQaDiagChannel, projectQaStatus, projectQaUi} from '../device/qa-diag.mjs';
import {evaluateSingleAuthorizedDevice} from '../device/scene-leave-ui.mjs';
import {openOwnedForward, QA_REMOTE_FORWARD, sceneDevtoolsSocket} from '../device/scene-leave-cdp.mjs';
import {createHudDomSession} from '../device/scene-dom.mjs';

if (!process.argv.includes('--probe')) throw new Error('probe-flag-required');
const android = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.dirname(android);
const config = loadEffectiveConfig().config;
const {adbPath: adb, serial, packageName} = config;
if (!adb || !serial || !packageName) throw new Error('device-config-incomplete');
const runId = process.env.RN_ANDROID_RUN_ID || `rn-041-probe-${Date.now()}-${randomUUID().slice(0, 6)}`;
const run = await createRun({reportsDir: path.join(android, '.reports', 'runs'), runId, kind: 'rn-041-checkpoint-probe'});
let lease = null, qaForward = null, cdpForward = null;
let state = 'env-block', reason = 'checkpoint-probe-incomplete';
let cleanup = 'passed';
const failures = [];

try {
  const rawDevices = execFileSync(adb, ['devices'], {encoding: 'utf8', timeout: 8000});
  if (!evaluateSingleAuthorizedDevice(rawDevices, serial).ok) throw new Error('device-ownership');
  const forwards = execFileSync(adb, ['forward', '--list'], {encoding: 'utf8', timeout: 8000}).trim();
  if (forwards) throw new Error('forward-present');
  lease = await acquireLease(path.join(root, '.secrets', 'android-exclusive.lease'), {runId});
  const device = await bindWalkDevice({adb, serial, packageName});
  await device.verify();
  const account = await readAccountConfig({scope: 'android-exclusive', exclusiveAccount: true});
  const accountTag = 'sha256:' + createHash('sha256').update(account.openid).digest('hex').slice(0, 12);
  qaForward = await openOwnedForward({adb, serial, remote: QA_REMOTE_FORWARD, name: 'rn041-qa'});
  const qa = createQaDiagChannel({base: qaForward.base, timeoutMs: 7000});
  const before = projectQaStatus(await qa.get('/__qa/status'));
  if (before.ok !== true || before.connection?.accountTag !== accountTag || before.scene?.locId !== 'roam'
      || before.connection?.realmScene !== 'city' || before.connection?.routeReady !== true)
    throw new Error('checkpoint-binding-unverified');
  const ui = projectQaUi(await qa.get('/__qa/ui'));
  cdpForward = await openOwnedForward({adb, serial, remote: `localabstract:${sceneDevtoolsSocket(device.pid)}`, name: 'rn041-cdp'});
  const dom = await createHudDomSession({base: cdpForward.base, packageName}).read();
  const after = projectQaStatus(await qa.get('/__qa/status'));
  await device.verify();
  if (after.ok !== true || after.connection?.accountTag !== accountTag || after.scene?.locId !== before.scene?.locId
      || after.connection?.wireEpoch !== before.connection?.wireEpoch
      || after.connection?.initLoadGen !== before.connection?.initLoadGen
      || after.connection?.locSeq !== before.connection?.locSeq)
    throw new Error('checkpoint-binding-changed');
  const menu = ui.hudMenu;
  const observation = {
    source: 'live-qa-and-hud', scene: after.scene?.locId ?? null,
    identity: after.player?.identity ?? null, grounded: after.player?.grounded ?? null,
    inVehicle: after.player?.inVehicle ?? null, speed: after.player?.speed ?? null,
    position: {x: after.player?.x ?? null, y: after.player?.y ?? null, z: after.player?.z ?? null},
    topPanel: ui.topPanel ?? null, qaPanels: ui.panelIds ?? [], domPanels: dom.panelIds ?? [],
    menu: menu ? {id: menu.id ?? null, options: (menu.options ?? []).map(o => ({id: o.id, blocked: o.blocked === true}))} : null,
    dutyProjectionPresent: Boolean(dom.policeDuty), equipProjectionPresent: Boolean(dom.policeEquip),
  };
  await writeFile(path.join(run.dir, 'checkpoint-observation.json'), JSON.stringify(observation, null, 2) + '\n');
  await run.event({stage: 'checkpoint-binding', status: 'verified'});
  console.log(JSON.stringify({runId, observation}));
  state = 'observed';
  reason = undefined;
} catch (error) {
  reason = /^[a-z0-9-]{1,100}$/.test(error?.message ?? '') ? error.message : 'checkpoint-probe-failed';
  await run.event({stage: 'checkpoint-binding', status: 'blocked', reason}).catch(() => {});
} finally {
  for (const [name, forward] of [['cdp', cdpForward], ['qa', qaForward]]) {
    if (!forward) continue;
    try { if ((await forward.close())?.ok !== true) failures.push(`${name}-forward-cleanup-failed`); }
    catch { failures.push(`${name}-forward-cleanup-failed`); }
  }
  if (lease) try { await lease.release(); } catch { failures.push('lease-release-failed'); }
  if (failures.length) { cleanup = 'failed'; state = 'env-block'; reason = 'cleanup-unverified'; }
  await run.finish({status: state, reason, cleanup});
  if (state !== 'observed') { console.error(JSON.stringify({runId, status: state, reason, failures})); process.exitCode = 2; }
}
