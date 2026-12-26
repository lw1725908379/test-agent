/*
 * PM-only promotion of a reviewed Product-B plan into plan-B.json (PM tooling
 * layer). Requires a snapshot, item id and PM-reviewed plan SHA-256; freezes the
 * plan bytes under plans/, records a ready ticket and atomically renames the
 * queue file. Owns only snapshots under android/.reports/pm; a replacement
 * additionally needs the old digest, explicit owner and no build receipt.
 * PM is the sole queue writer; workers must not call this entry.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [snapshot, id, approvedSha256, owner, supersedesSha256] = process.argv.slice(2);
if (!/^[a-f0-9]{16}$/.test(snapshot ?? '') ||
    !/^AND-ROW-\d+(?:-\d+)*$/.test(id ?? '') ||
    !/^[a-f0-9]{64}$/.test(approvedSha256 ?? ''))
  throw Error('usage: dispatch-b.mjs <snapshot> <item> <PM-reviewed-plan-sha256> [owner] [supersedes-sha256]');
const root = fileURLToPath(new URL('../../', import.meta.url));
const rel = 'android/.reports/pm/' + snapshot;
const base = join(root, rel);
const read = name => JSON.parse(readFileSync(join(base, name), 'utf8'));
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const source = read('source-A.json');
const b = read('plan-B.json');
if (source.snapshot !== snapshot || b.snapshot !== snapshot || !Array.isArray(b.rows)) throw Error('snapshot mismatch');
const item = source.rows.find(x => x.id === id);
const claim = read('claims/' + id + '.json');
if (!item || claim.snapshot !== snapshot || claim.id !== id || claim.role !== 'A' || !claim.agentId)
  throw Error('missing valid Product A claim');
if (hash(join(root, item.spec)) !== item.specSha256 || hash(join(root, item.contract)) !== item.contractSha256)
  throw Error('PC baseline drift; PM must re-review');
const planPath = rel + '/plans/' + id + '.md';
if (hash(join(root, planPath)) !== approvedSha256) throw Error('plan changed after PM review');
const frozenPlanPath = rel + '/plans/' + id + '.' + approvedSha256 + '.md';
const planBytes = readFileSync(join(root, planPath));
if (createHash('sha256').update(planBytes).digest('hex') !== approvedSha256) throw Error('plan changed while freezing');
try { writeFileSync(join(root, frozenPlanPath), planBytes, { flag: 'wx' }); }
catch (error) { if (error.code !== 'EEXIST' || hash(join(root, frozenPlanPath)) !== approvedSha256) throw error; }
const old = b.rows.find(x => x.id === id);
if (old) {
  if (old.planSha256 === approvedSha256 && old.planPath === frozenPlanPath && (!owner || old.owner === owner)) {
    console.log(JSON.stringify({ id, status: 'already-dispatched', planSha256: approvedSha256 }));
    process.exit(0);
  }
  if (old.status !== 'ready' || old.planSha256 !== supersedesSha256 || !owner || existsSync(join(root, old.receipt)))
    throw Error('replacement requires the old digest, explicit owner, ready state and no build receipt; coordinate owner first');
  const historyPath = join(base, 'plans', `${id}.dispatch-${old.planSha256}.json`);
  try { writeFileSync(historyPath, JSON.stringify(old, null, 2) + '\n', { flag: 'wx' }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  b.rows.splice(b.rows.indexOf(old), 1);
}
{
  const stem = id.replace(/^AND-/, '');
  const ticket = { id, role: 'B', status: 'ready', planPath: frozenPlanPath, planSha256: approvedSha256,
    reviewPath: rel + '/plans/' + id + '.pm.md', owner: owner || null,
    sourceSpec: item.spec, sourceContract: item.contract, specSha256: item.specSha256,
    contractSha256: item.contractSha256, productAgent: claim.agentId,
    writable: [`android/specs/${stem}.spec.mjs`, `android/specs/${stem}.assert.json`],
    receipt: rel + '/builds/' + id + '.json', dispatchedAt: new Date().toISOString() };
  b.rows.push(ticket);
  const temp = join(base, '.plan-B-' + randomUUID() + '.tmp');
  writeFileSync(temp, JSON.stringify(b, null, 2) + '\n', { flag: 'wx' });
  renameSync(temp, join(base, 'plan-B.json')); // PM is the queue's sole writer.
  console.log(JSON.stringify(ticket));
}
