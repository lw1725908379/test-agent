/*
 * PM preparation entry: freeze PC spec/contract source into a new dispatch
 * snapshot (PM tooling layer). Reads the evidence queue and test/specs, then
 * writes source-A/plan-B/ready-C/fix-D/registry under android/.reports/pm/<snapshot>
 * with exclusive flags. Starts no worker and never edits existing queues; PM owns
 * later dispatch.json/slot assignment and all worker lifecycles.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const source = 'android/.reports/watchdog/queue.json';
const bytes = path => readFileSync(join(root, path));
// Parse UTF-8 JSON, tolerating a leading BOM left by legacy queue writers.
const json = path => JSON.parse(bytes(path).toString('utf8').replace(/^\uFEFF/, ''));
const digest = value => createHash('sha256').update(value).digest('hex');
const index = json(source);
const saved = Array.isArray(index) ? index : index.rows;
if (!Array.isArray(saved)) throw Error('invalid evidence queue format');
const names = readdirSync(join(root, 'test/specs')).filter(s => s.endsWith('.spec.mjs')).sort();
const lookup = new Map(saved.map(entry => [entry.source, entry]));
if (lookup.size !== saved.length) throw Error('duplicate evidence queue source');
const rows = names.map(name => {
  const spec = 'test/specs/' + name, contract = spec.replace(/\.spec\.mjs$/, '.assert.json');
  const old = lookup.get(name), raw = json(contract);
  return { id: 'AND-' + name.replace(/\.spec\.mjs$/, ''), spec, contract,
    specSha256: digest(bytes(spec)), contractSha256: digest(bytes(contract)),
    assertionIds: (raw.assertions ?? []).map(a => a.id),
    priorDiscoveryIds: old?.testIds ?? [], priorSourceKind: old?.pcSourceKind ?? null,
    priorCaseIds: old?.caseIds ?? [], status: 'unassigned' };
});
const snapshot = digest(JSON.stringify(rows)).slice(0, 16);
const base = join(root, 'android/.reports/pm', snapshot);
mkdirSync(dirname(base), { recursive: true });
mkdirSync(base); // Refuse overwriting any prior claims or state.
for (const dir of ['claims', 'plans', 'builds', 'acceptance', 'repairs', 'workers'])
  mkdirSync(join(base, dir));
// Exclusive-create write: a pre-existing file fails rather than being overwritten,
// preserving earlier snapshots/claims in this batch.
const put = (name, value) => writeFileSync(join(base, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
put('source-A.json', { snapshot, source, sourceDigest: digest(bytes(source)), rows });
for (const name of ['plan-B.json', 'ready-C.json', 'fix-D.json'])
  put(name, { snapshot, rows: [] });
put('registry.json', { snapshot, state: 'prepared', slots: { slot1: null, slot2: null }, deviceLease: null });
console.log(JSON.stringify({ snapshot, rows: rows.length, evidenceRows: saved.length,
  withoutPriorDiscovery: rows.filter(r => !r.priorDiscoveryIds.length).length, base }));
