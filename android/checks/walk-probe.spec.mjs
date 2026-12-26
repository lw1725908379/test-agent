/*
 * Hybrid motion probe entry (checks layer). Optionally loads a route manifest
 * from RN_ANDROID_WALK_ROUTE and delegates device binding, live Unity sampling
 * and any calibrated joystick route to flows/walk-run.mjs. Evidence is emitted
 * only via info.attach in finally; this spec owns no device/touch channel and
 * keeps failures fail-closed with a reason-coded status.
 */
import { test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { runWalkProbe } from '../flows/walk-run.mjs';

test('Hybrid motion probe and optional calibrated joystick route', async ({}, info) => {
  const replays = [];
  const file = process.env.RN_ANDROID_WALK_ROUTE;
  let outcome;
  try {
    const manifest = file ? await readFile(file,'utf8').then(JSON.parse).catch(() => {
      throw new Error('walk-manifest-unreadable');
    }) : undefined;
    outcome = await runWalkProbe({
      adb:process.env.RN_ANDROID_ADB, serial:process.env.RN_ANDROID_SERIAL,
      packageName:process.env.RN_ANDROID_PACKAGE,
      manifest, serverJar:process.env.RN_ANDROID_SCRCPY_SERVER,
      record:event => replays.push(event),
    });
  } catch (error) {
    const reason = /^[\w-]+$/.test(error.message) ? error.message : 'walk-probe-failed';
    outcome = { status:'failed', reason };
    throw new Error(reason);
  } finally {
    await info.attach('walk-evidence', {
      body:JSON.stringify({ outcome, events:replays },null,2),
      contentType:'application/json',
    });
  }
});
