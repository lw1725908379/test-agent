/**
 * Offline SIL tests: production qa-diag + frontendDisplay against a local
 * fake device. No adb, no USB, no real screenshots. Failures are simulation.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createQaDiagChannel, projectQaStatus} from '../device/qa-diag.mjs';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {evaluateResult} from '../tools/check-frontend-display.mjs';
import {buildResult} from '../tools/police-display-fixture.mjs';
import {createFakeAdb, startQaHttp, createSimWorld, createVirtualClock, createPrng} from './device.mjs';
import {
  startSimChannel, sampleAllRoutes, diffAgainstCassette, defaultCassettePaths, readJson, scanHistoricalIntercept,
} from './cassette.mjs';

const specs = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../specs');

test('SIL HTTP plus production channel covers the eight QA routes', async () => {
  const sim = await startSimChannel({seed: 0xC0FFEE});
  try {
    const sample = await sampleAllRoutes(sim.channel);
    assert.equal(sample.projected.status.ok, true);
    assert.equal(sample.projected.host.ok, true);
    assert.equal(sample.raw.ping.ok, true);
    assert.equal(sample.projected.ui.ok, true);
    assert.equal(sample.projected.entities.ok, true);
    assert.equal(sample.raw.stand.ok, true);
    assert.equal(sample.raw.path.ok, true);
    assert.equal(sample.raw.trajectory.ok, true);
    await assert.rejects(sim.channel.get('/__qa/unknown'), /qa route invalid/);
  } finally { await sim.close(); }
});

test('identity oracle follows cassette faction through projectQaStatus', async () => {
  const sim = await startSimChannel();
  try {
    const sample = await sampleAllRoutes(sim.channel);
    const cassette = readJson(defaultCassettePaths().status);
    assert.equal(sample.projected.status.player.identity, cassette.player.faction);
    const conflict = projectQaStatus({...cassette, player: {...cassette.player, faction: 'police', identity: 'civilian'}});
    assert.equal(conflict.player.identity, 'police');
  } finally { await sim.close(); }
});

test('fault switches: disconnect, missing host, stuck panel, stale frame', async () => {
  const disconnect = await startSimChannel({faults: {disconnect: true}});
  try {
    const ping = await disconnect.channel.get('/__qa/ping');
    assert.equal(ping.ok, false);
  } finally { await disconnect.close(); }

  const hostDown = await startSimChannel({faults: {missingHost: true}});
  try {
    const host = await hostDown.channel.get('/__qa/host');
    assert.equal(host.ok, false);
  } finally { await hostDown.close(); }

  const panel = await startSimChannel({faults: {panelStuck: true}});
  try {
    const ui = await panel.channel.get('/__qa/ui');
    assert.equal(ui.topPanel, 'hintCard');
    assert.equal(ui.panelsOpen, true);
  } finally { await panel.close(); }

  const frozen = 1_700_000_000_000;
  const clock = createVirtualClock({startMs: frozen});
  const world = createSimWorld({cassetteStatus: readJson(defaultCassettePaths().status), clock, prng: createPrng(1), faults: {staleFrame: true}});
  const http = await startQaHttp(world);
  try {
    const channel = createQaDiagChannel({base: http.base, timeoutMs: 2000});
    clock.advance(5000);
    const status = await channel.get('/__qa/status');
    assert.equal(status.timestampMs, readJson(defaultCassettePaths().status).timestampMs);
  } finally { await http.close(); }
});

test('port-in-use fails then port 0 flexible bind succeeds', async () => {
  const world = createSimWorld({cassetteStatus: readJson(defaultCassettePaths().status), clock: createVirtualClock(), prng: createPrng(2)});
  const first = await startQaHttp(world, {port: 0});
  await assert.rejects(startQaHttp(world, {port: first.port}));
  const second = await startQaHttp(world, {port: 0});
  assert.notEqual(second.port, first.port);
  await first.close();
  await second.close();
});

test('fake ADB records forwards without spawning a process', async () => {
  const adb = createFakeAdb();
  assert.match(await adb.run('adb', adb.serial, ['devices']), /sim-device/);
  assert.equal(await adb.run('adb', adb.serial, ['forward', 'tcp:0', 'tcp:18790']), '18791');
  assert.match(await adb.run('adb', adb.serial, ['forward', '--list']), /tcp:18791/);
});

test('cassette replay diffs loc and identity; historical display gate is independent of top-level passed', async () => {
  const sim = await startSimChannel({seed: 0xC0FFEE});
  try {
    const sample = await sampleAllRoutes(sim.channel);
    const cassetteStatus = readJson(defaultCassettePaths().status);
    const historicalResult = readJson(defaultCassettePaths().result);
    const diff = diffAgainstCassette({projected: sample.projected, cassetteStatus, historicalResult});
    assert.equal(diff.kind, 'simulation');
    assert.equal(diff.rows.find(r => r.field === 'scene.locId').match, true);
    assert.equal(diff.rows.find(r => r.field === 'player.identity<-faction').match, true);
    assert.equal(historicalResult.status, 'passed');
    assert.equal(historicalResult.frontendDisplay.steps[1].status, 'blocked');
    assert.equal(diff.rows.find(r => r.field === 'historical-frontendDisplay-gate').match, true);
  } finally { await sim.close(); }
});

test('createCityCaseRuntime providers.qaChannel skips ADB forward', async () => {
  const sim = await startSimChannel();
  const dir = mkdtempSync(path.join(tmpdir(), 'rn-sim-runtime-'));
  const contract = JSON.parse(readFileSync(path.join(specs, 'RN-038.assert.json'), 'utf8'));
  try {
    const runtime = createCityCaseRuntime({
      caseId: 'RN-038', name: 'sim-runtime', module: 'sim', scope: 'sim-qa',
      info: {outputPath: name => path.join(dir, name)},
      contract, gateExpectations: {desk: 'verified'},
      providers: {qaChannel: sim.channel, mode: 'sim'},
      mode: 'sim',
    });
    assert.equal(runtime.simMode, 'sim');
    const channel = await runtime.reopenQa();
    const status = await channel.get('/__qa/status');
    assert.equal(status.ok, true);
  } finally { await sim.close(); }
});

test('display mutation: pending gate with success shot is caught; missing bytes is shot-source-missing', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rn-sim-mut-'));
  const contract = JSON.parse(readFileSync(path.join(specs, 'RN-038.assert.json'), 'utf8'));
  const result = buildResult(contract, dir);
  result.gates.desk = 'pending';
  const unmet = evaluateResult(result, {contract: contract.frontendDisplay});
  assert.equal(unmet.some(v => v.code === 'shot-claim-unverified'), true);
  result.gates.desk = 'verified';
  result.screenshots.entries[0].bytes = 0;
  const missing = evaluateResult(result, {contract: contract.frontendDisplay});
  assert.equal(missing.some(v => v.code === 'shot-source-missing'), true);
});

test('historical non-passed intercept rate is computed without touching devices', () => {
  const stats = scanHistoricalIntercept();
  assert.equal(stats.kind, 'simulation');
  assert.ok(stats.total >= 1);
  assert.ok(stats.interceptRateOfNonPassed >= 0);
});
