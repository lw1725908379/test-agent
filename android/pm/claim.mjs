/*
 * Product-A slot claim entry (PM tooling layer). Validates that PM's dispatch
 * assigned the given item/role to the slot before writing an exclusive claim
 * receipt under android/.reports/pm/<snapshot>/claims. Does not modify the
 * dispatch or queue; claims are one-shot and reassignment needs PM review.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [snapshot, slot, id, agentId] = process.argv.slice(2);
if (!/^[a-f0-9]{16}$/.test(snapshot ?? '') || !/^slot[12]$/.test(slot ?? '') ||
    !/^AND-ROW-\d+(?:-\d+)*$/.test(id ?? '') ||
    !/^[a-zA-Z0-9/_:-]{1,120}$/.test(agentId ?? ''))
  throw Error('usage: node android/pm/claim.mjs <snapshot> <slot1|slot2> <item> <actual-agent-id>');
const base = fileURLToPath(new URL('../.reports/pm/' + snapshot + '/', import.meta.url));
const dispatch = JSON.parse(readFileSync(join(base, 'dispatch.json'), 'utf8'));
if (dispatch.snapshot !== snapshot || dispatch.slots?.[slot]?.id !== id ||
    dispatch.slots?.[slot]?.role !== 'A') throw Error('not assigned by PM');
if (dispatch.slots[slot].owner && dispatch.slots[slot].owner !== agentId)
  throw Error('slot assigned to a different agent; contact PM');
const receipt = { snapshot, slot, id, agentId, role: 'A', claimedAt: new Date().toISOString() };
try {
  writeFileSync(join(base, 'claims', id + '.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
} catch (error) {
  if (error.code === 'EEXIST') throw Error('already claimed; PM must review owner before reassignment');
  throw error;
}
console.log(JSON.stringify(receipt));
