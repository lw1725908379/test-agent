/**
 * Purpose: build Android-only COS object keys with a fixed namespace, so
 * Android evidence cannot collide with or overwrite the PC run namespace.
 * Layer: pure framework helper; no I/O, no upload, no bucket selection.
 */
import path from 'node:path';
/**
 * Build an Android object key `<prefix>/android/<environment>/<executorId>/
 * <runId>/<relativePath>`. Pure namespace builder; does not upload or choose a
 * bucket.
 * @param prefix object prefix; each segment must be /^[a-z0-9][a-z0-9-]{0,79}$/,
 *   must not contain a 'runs' segment (PC namespace guard).
 * @param environment executorId runId identity parts, same segment pattern.
 * @param relativePath POSIX relative path; rejects backslashes, absolute paths
 *   and '.'/'..' segments to prevent traversal.
 * @returns the namespaced key string. Throws `artifact-identity-invalid`,
 *   `artifact-prefix-invalid` or `artifact-path-invalid` on bad input.
 */
export function androidArtifactKey({prefix,environment,executorId,runId,relativePath}) {
 const part=/^[a-z0-9][a-z0-9-]{0,79}$/;
 if(![environment,executorId,runId].every(x=>typeof x==='string'&&part.test(x)))throw new Error('artifact-identity-invalid');
 const root=String(prefix??'').replace(/\/$/,'');
 if(!root||root.split('/').some(x=>!part.test(x))||root.split('/').includes('runs'))throw new Error('artifact-prefix-invalid');
 if(typeof relativePath!=='string'||!relativePath||relativePath.includes('\\')||path.posix.isAbsolute(relativePath)||relativePath.split('/').some(x=>!x||x==='.'||x==='..'||!/^[a-zA-Z0-9._-]+$/.test(x)))throw new Error('artifact-path-invalid');
 return `${root}/android/${environment}/${executorId}/${runId}/${relativePath}`;
}
