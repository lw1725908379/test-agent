/**
 * Purpose: a single-file mutual-exclusion lease used to serialize Android runs
 * and the local runner on one host.
 * Layer: framework primitive; no product/network/device access. Creates a
 * lease file with 'wx' and 0600, writes token/pid/runId, and removes it only on
 * a verified release. Scope is this filesystem only, not a cross-host lease.
 */
import {open,readFile,unlink} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';

/**
 * Acquire a cross-process lease on `file` (this filesystem only). Never steals
 * a stale or unknown owner: 'wx' fails if the file exists, and release requires
 * a matching token.
 * @param file path to the lease file.
 * @param runId caller run id, validated as /^[a-z0-9-]{1,80}$/.
 * @returns an object with an async `release()`; throws `lease-run-id-invalid`,
 *   `lease-occupied` or `lease-write-unverified` on failure.
 * Side effect: creates `file` (0600) containing token/pid/runId.
 */
export async function acquireLease(file,{runId}={}) {
 if(!/^[a-z0-9-]{1,80}$/.test(runId??''))throw new Error('lease-run-id-invalid');
 const token=randomUUID();let handle;
 try {handle=await open(file,'wx',0o600)} catch(e) {if(e.code==='EEXIST')throw new Error('lease-occupied');throw e}
 try {await handle.writeFile(JSON.stringify({token,pid:process.pid,runId})+'\n');await handle.close()}
 catch(e){await handle.close().catch(()=>{});throw new Error('lease-write-unverified',{cause:e})}
 let released=false;
 /**
  * Release the lease: idempotent within this handle. Re-reads the file and
  * unlinks only while the token still matches, so a replaced/stale lease is
  * never removed (throws `lease-owner-changed`). No return value.
  */
 return {async release(){if(released)return;const value=JSON.parse(await readFile(file,'utf8'));if(value.token!==token)throw new Error('lease-owner-changed');await unlink(file);released=true}};
}
