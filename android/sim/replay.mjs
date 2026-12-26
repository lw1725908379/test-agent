/**
 * CLI: replay a cassette through the SIL fake device and print a JSON report.
 *
 * Usage: node sim/replay.mjs [--seed=12648430] [--out=android/.reports/runs/sim-...]
 * Does not connect a phone. Output kind is always simulation.
 */
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  startSimChannel, sampleAllRoutes, diffAgainstCassette, defaultCassettePaths, readJson, scanHistoricalIntercept,
} from './cassette.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const seedArg = process.argv.find(a => a.startsWith('--seed='));
const outArg = process.argv.find(a => a.startsWith('--out='));
const seed = seedArg ? Number(seedArg.slice('--seed='.length)) : 0xC0FFEE;
const out = outArg
  ? path.resolve(outArg.slice('--out='.length))
  : path.resolve(HERE, '../.reports/runs/sim-replay-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 15));

const sim = await startSimChannel({seed});
try {
  const sample = await sampleAllRoutes(sim.channel);
  const cassetteStatus = readJson(defaultCassettePaths().status);
  const historicalResult = readJson(defaultCassettePaths().result);
  const diff = diffAgainstCassette({projected: sample.projected, cassetteStatus, historicalResult});
  const intercept = scanHistoricalIntercept();
  const report = {
    kind: 'simulation',
    runId: path.basename(out),
    seed,
    virtualClockStartMs: sim.clock.now(),
    faultSwitches: sim.world.faults,
    assumptions: sim.world.assumptions,
    cassetteSources: defaultCassettePaths(),
    projected: {
      locId: sample.projected.status.scene?.locId ?? null,
      identity: sample.projected.status.player?.identity ?? null,
      hostOk: sample.projected.host.ok,
    },
    diff,
    intercept,
    deviceUsed: false,
    sameRunRealDeviceEvidence: false,
  };
  mkdirSync(out, {recursive: true});
  writeFileSync(path.join(out, 'sim-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await sim.close();
}
