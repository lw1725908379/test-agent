/**
 * Resolve a required door-key name from a product QA missing-tool menu through
 * the current read-only item dictionary. The product UI exposes the key name,
 * while `shared/dictionaries/items-weapons.json` binds that name to `key.opens`.
 */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(androidRoot, '..');

/**
 * Resolve one unique key item from a product missing-tool reason.
 * @param {string} blocked product menu blocked reason
 * @param {{items?:object[],productRoot?:string}} [options] injectable dictionary for offline tests
 * @returns {Promise<object>} {ok,item,reason} without modifying the product dictionary
 */
export async function resolveProductKeyItem(blocked, {items = null, productRoot = null} = {}) {
  if (typeof blocked !== 'string' || !blocked.trim()) return {ok: false, item: null, reason: 'missing-tool-reason-unavailable'};
  const prefix = '背包里需要 ';
  if (!blocked.includes(prefix)) return {ok: false, item: null, reason: 'missing-key-name-unrecognized'};
  let dictionaryItems = items;
  if (!Array.isArray(dictionaryItems)) {
    const root = productRoot || process.env.RN_ANDROID_PRODUCT_ROOT || path.resolve(workspaceRoot, '..', 'redname');
    let parsed;
    try { parsed = JSON.parse(await readFile(path.join(root, 'shared', 'dictionaries', 'items-weapons.json'), 'utf8')); }
    catch { return {ok: false, item: null, reason: 'product-item-dictionary-unavailable'}; }
    const table = parsed?.items ?? parsed;
    dictionaryItems = Array.isArray(table) ? table
      : table && typeof table === 'object' ? Object.entries(table).map(([id, item]) => ({id, ...(item ?? {})})) : [];
  }
  const matches = dictionaryItems.filter(item => item && typeof item.id === 'string'
    && typeof item.name === 'string' && item.key && typeof item.key.opens === 'string'
    && item.retired !== true && blocked.includes(item.name));
  if (matches.length !== 1) return {ok: false, item: null,
    reason: matches.length ? 'product-key-name-ambiguous' : 'product-key-name-unmapped'};
  const item = matches[0];
  return {ok: true, item: {id: item.id, name: item.name, lock: item.key.opens}, reason: null};
}
