/**
 * Record/replay helpers: load a real-device cassette and drive production
 * createQaDiagChannel against the local SIL HTTP server.
 *
 * Outputs stay under sim-* directories. Historical result.json is input only,
 * never overwritten. Kind is always simulation.
 */
import {readFileSync, readdirSync, statSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createQaDiagChannel, projectQaStatus, projectQaUi, projectQaHost, projectQaEntities} from '../device/qa-diag.mjs';
import {evaluateResult} from '../tools/check-frontend-display.mjs';
import {createPrng, createVirtualClock, createSimWorld, startQaHttp} from './device.mjs';

const ANDROID = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Read JSON and fail closed on parse errors. */
export function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/**
 * Default cassette: qa-final status plus ROW-012-014 historical run artefacts.
 * These files are replay inputs, not pass evidence.
 */
export function defaultCassettePaths() {
  const run = path.join(ANDROID, '.reports', 'runs', 'local-row012014-20261222-1630');
  return {
    status: path.join(ANDROID, '.reports', 'qa-final.json'),
    result: path.join(run, 'result.json'),
    walk: path.join(run, 'walk-events.jsonl'),
    face: path.join(run, 'face-reads.jsonl'),
    dock: path.join(run, 'dock-events.jsonl'),
    productLogs: path.join(run, 'product-logs.json'),
  };
}

/** Start SIL HTTP and a production QA channel pointed at it. */
export async function startSimChannel(opts = {}) {
  const seed = opts.seed ?? 12648430;
  const faults = opts.faults ?? {};
  const clock = createVirtualClock();
  const prng = createPrng(seed);
  const status = opts.cassetteStatus ?? readJson(defaultCassettePaths().status);
  const world = createSimWorld({cassetteStatus: status, clock, prng, faults});
  const httpServer = await startQaHttp(world, {port: 0});
  const channel = createQaDiagChannel({base: httpServer.base, timeoutMs: 2000});
  return {world, clock, seed, http: httpServer, channel, close: httpServer.close};
}

/** Fetch the eight production-whitelisted routes and project them. */
export async function sampleAllRoutes(channel) {
  const hostRaw = await channel.get('/__qa/host');
  const statusRaw = await channel.get('/__qa/status');
  const pingRaw = await channel.get('/__qa/ping');
  const uiRaw = await channel.get('/__qa/ui');
  const entitiesRaw = await channel.get('/__qa/entities');
  const standRaw = await channel.get('/__qa/stand?id=lenny');
  const pathRaw = await channel.get('/__qa/path?x=111&z=288.8');
  const trajRaw = await channel.get('/__qa/trajectory?since=0&limit=8');
  return {
    raw: {host: hostRaw, status: statusRaw, ping: pingRaw, ui: uiRaw, entities: entitiesRaw, stand: standRaw, path: pathRaw, trajectory: trajRaw},
    projected: {
      host: projectQaHost(hostRaw),
      status: projectQaStatus(statusRaw),
      ui: projectQaUi(uiRaw),
      entities: projectQaEntities(entitiesRaw),
    },
  };
}

/**
 * Compare SIL projections with the cassette status and historical result display.
 * Differences are simulation observations, not a device pass/fail.
 */
export function diffAgainstCassette(input) {
  const projected = input.projected;
  const cassetteStatus = input.cassetteStatus;
  const historicalResult = input.historicalResult;
  const rows = [];
  const loc = projected.status?.scene?.locId ?? null;
  const cassetteLoc = cassetteStatus?.scene?.locId ?? null;
  rows.push({field: 'scene.locId', cassette: cassetteLoc, sim: loc, match: loc === cassetteLoc});
  const faction = projected.status?.player?.identity ?? null;
  const cassetteFaction = cassetteStatus?.player?.faction ?? cassetteStatus?.player?.identity ?? null;
  rows.push({field: 'player.identity<-faction', cassette: cassetteFaction, sim: faction, match: faction === cassetteFaction});
  const display = historicalResult?.frontendDisplay;
  const displayViolations = historicalResult ? evaluateResult(historicalResult, {contract: null}) : [{code: 'no-historical-result'}];
  const stepTwo = display?.steps?.[1]?.status;
  rows.push({
    field: 'historical-frontendDisplay-gate',
    cassette: historicalResult?.status ?? null,
    sim: displayViolations.length === 0 ? 'gate-ok' : displayViolations.map(v => v.code).join(','),
    match: displayViolations.length === 0,
    note: stepTwo === 'blocked' ? 'top-level passed can coexist with blocked story step' : null,
  });
  return {
    kind: 'simulation',
    allMatch: rows.every(row => row.match),
    rows,
  };
}

/** Classify whether an offline display/evidence gate would have caught a historical failure. */
export function classifyHistoricalResult(result) {
  const status = result?.status ?? 'unknown';
  const passed = status === 'passed';
  const violations = evaluateResult(result, {contract: null});
  return {
    status,
    passed,
    offlineGateDetected: violations.length > 0,
    codes: violations.map(v => v.code),
  };
}

/** Walk .reports/runs result.json files and compute intercept rate. Missing dirs fail closed as empty. */
export function scanHistoricalIntercept(runsDir) {
  const root = runsDir || path.join(ANDROID, '.reports', 'runs');
  let files = [];
  try {
    files = readdirSync(root).flatMap(name => {
      const dir = path.join(root, name);
      try {
        if (!statSync(dir).isDirectory()) return [];
        const file = path.join(dir, 'result.json');
        return statSync(file).isFile() ? [file] : [];
      } catch {
        return [];
      }
    });
  } catch {
    files = [];
  }
  const rows = files.map(file => {
    try {
      return {file, ...classifyHistoricalResult(readJson(file))};
    } catch {
      return {file, status: 'unreadable', passed: false, offlineGateDetected: true, codes: ['result-unreadable']};
    }
  });
  const nonPassed = rows.filter(row => !row.passed);
  const intercepted = nonPassed.filter(row => row.offlineGateDetected);
  const rate = nonPassed.length ? Number((intercepted.length / nonPassed.length).toFixed(3)) : 0;
  return {
    kind: 'simulation',
    total: rows.length,
    passed: rows.filter(row => row.passed).length,
    nonPassed: nonPassed.length,
    intercepted: intercepted.length,
    interceptRateOfNonPassed: rate,
  };
}
