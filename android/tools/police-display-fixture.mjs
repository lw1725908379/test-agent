/**
 * Offline frontendDisplay fixture generator for the Android police batch.
 *
 * Purpose: verify `assert.json.frontendDisplay` contracts, gate `requires`,
 * screenshot label consistency and the runner mapping WITHOUT a device. Every
 * PNG written here is a synthetic >=1KB fixture, never real-device evidence.
 *
 * Usage: node tools/police-display-fixture.mjs [--out <dir>] [--json]
 * Layer: tools (offline). Writes only under a temp directory by default.
 */
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SPECS = path.resolve(HERE, '../specs');

/** Case ids covered by this batch (07 警察执勤与执法). */
export const POLICE_CASES = Object.freeze(['RN-038', 'RN-039', 'RN-040', 'RN-041', 'RN-042', 'RN-043', 'RN-044']);

/** Build the gate map a fully-passing run of one case would produce. */
export function gatesFor(contract) {
  const keys = new Set();
  for (const shot of contract.frontendDisplay?.shots ?? []) {
    for (const key of Object.keys(shot.requires ?? {})) keys.add(key);
  }
  return Object.fromEntries([...keys].map(key => [key, 'verified']));
}

/**
 * Build one synthetic result.json payload for a contract.
 * @param {object} contract parsed assert.json
 * @param {string} dir directory holding the fixture PNGs
 */
export function buildResult(contract, dir) {
  const shots = contract.frontendDisplay?.shots ?? [];
  const entries = shots.map(shot => {
    const file = path.join(dir, shot.name);
    writeFileSync(file, Buffer.alloc(2048, 7));
    return {name: shot.name, file, bytes: 2048};
  });
  return {
    schemaVersion: 2,
    caseId: contract.caseId,
    status: 'passed',
    reason: null,
    gates: gatesFor(contract),
    screenshots: {entries},
    frontendDisplay: {
      schemaVersion: 1,
      steps: (contract.frontendDisplay?.steps ?? []).map((step, index) => ({
        index: index + 1, name: step.name, status: 'passed', durationMs: 1,
        message: '离线 fixture 派生（非真机证据）', evidenceRefs: step.evidenceRefs ?? [],
      })),
      shots: shots.map(shot => ({name: shot.name, label: shot.label, requires: shot.requires ?? {}})),
    },
  };
}

/** Write one fixture result.json per case and return the paths. */
export function writeFixtures({out = path.join(os.tmpdir(), 'rn-android-police-fd'), cases = POLICE_CASES} = {}) {
  mkdirSync(out, {recursive: true});
  const written = [];
  for (const caseId of cases) {
    const contract = JSON.parse(readFileSync(path.join(SPECS, `${caseId}.assert.json`), 'utf8'));
    const dir = path.join(out, caseId);
    mkdirSync(dir, {recursive: true});
    const result = buildResult(contract, dir);
    const file = path.join(dir, 'result.json');
    writeFileSync(file, JSON.stringify(result, null, 2));
    written.push({caseId, file});
  }
  return written;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outIdx = process.argv.indexOf('--out');
  const out = outIdx > 0 ? path.resolve(process.argv[outIdx + 1]) : undefined;
  const written = writeFixtures({out});
  if (process.argv.includes('--json')) console.log(JSON.stringify({ok: true, written}, null, 2));
  else for (const item of written) console.log(`${item.caseId} -> ${item.file}`);
}
