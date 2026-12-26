/**
 * Read a bounded product item catalog for source-backed Android test setup.
 * This module only reads the product checkout; it never edits product files or
 * sends item grants. GM setup and business touch remain spec responsibilities.
 */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(androidRoot, '..');

/**
 * Load normalized product item metadata from the read-only shared dictionary.
 * @param {{items?:object[],productRoot?:string}} [options] injected items for offline tests
 * @returns {Promise<object>} {ok,items,reason}; item metadata includes only id/name/cat/sell/key/retired
 */
export async function readProductItems({items = null, cargo = null, productRoot = null} = {}) {
  let source = items;
  let cargoSource = cargo;
  let parsed = null;
  const needFile = !Array.isArray(source) || !Array.isArray(cargoSource);
  if (needFile) {
    const root = productRoot || process.env.RN_ANDROID_PRODUCT_ROOT || path.resolve(workspaceRoot, '..', 'redname');
    try { parsed = JSON.parse(await readFile(path.join(root, 'shared', 'dictionaries', 'items-weapons.json'), 'utf8')); }
    catch {
      if (!Array.isArray(source)) return {ok: false, items: [], cargo: [], reason: 'product-item-dictionary-unavailable'};
      parsed = {};
    }
  }
  if (!Array.isArray(source)) {
    const table = parsed?.items ?? parsed;
    source = Array.isArray(table) ? table
      : table && typeof table === 'object' ? Object.entries(table).map(([id, item]) => ({id, ...(item ?? {})})) : [];
  }
  if (!Array.isArray(cargoSource)) cargoSource = Array.isArray(parsed?.cargo) ? parsed.cargo : [];
  const normalized = source.filter(item => item && typeof item.id === 'string' && item.id)
    .map(item => ({id: item.id, name: typeof item.name === 'string' ? item.name : '',
      cat: typeof item.cat === 'string' ? item.cat : '',
      sell: Number.isFinite(item.sell) ? item.sell : null,
      price: Number.isFinite(item.price) ? item.price : null,
      retired: item.retired === true,
      key: item.key && typeof item.key === 'object' && typeof item.key.opens === 'string' ? {opens: item.key.opens} : null}));
  const cargoRows = cargoSource.filter(item => item && typeof item.id === 'string' && item.id && item.retired !== true)
    .map(item => ({id: item.id, name: typeof item.name === 'string' ? item.name : '',
      price: Number.isFinite(item.price) ? item.price : null}));
  return {ok: true, items: normalized, cargo: cargoRows, reason: null};
}

/**
 * Pick a current product cargo crate for GM hand setup. Prefers electronics
 * crate when present so the smuggler queue has a priced good.
 */
export function selectProductCargo(cargo, {preferId = 'crate_electronics'} = {}) {
  if (!Array.isArray(cargo)) return null;
  return cargo.find(item => item.id === preferId) ?? cargo.find(item => item.price > 0) ?? cargo[0] ?? null;
}

/**
 * Pick an active valuable that can seed a sale, preferring items not already
 * visible in the live bag. This chooses a product-dictionary candidate only;
 * caller must verify grant and sale through current product UI/QA state.
 * @param {object[]} items normalized output from readProductItems
 * @param {{existingNames?:string[],minSell?:number}} [options]
 * @returns {object|null} selected item metadata, or null when no safe candidate exists
 */
const NON_FENCEABLE_VALUABLE_IDS = new Set([
  'buletti_soltempra',
  'lottery_win_1m',
  'lottery_win_250k',
]);

export function selectProductValuable(items, {existingNames = [], minSell = 15_000, excludeIds = []} = {}) {
  if (!Array.isArray(items)) return null;
  const existing = new Set(existingNames.filter(name => typeof name === 'string' && name));
  const excluded = new Set([...NON_FENCEABLE_VALUABLE_IDS, ...(Array.isArray(excludeIds) ? excludeIds : [])]);
  const candidates = items.filter(item => item.cat === 'valuable' && item.retired !== true
    && !excluded.has(item.id)
    && item.sell !== null && item.sell >= minSell && typeof item.name === 'string' && item.name)
    .sort((a, b) => a.sell - b.sell || a.id.localeCompare(b.id));
  return candidates.find(item => !existing.has(item.name)) ?? null;
}

/**
 * PC ROW-122/330 fill the bag with 1×1 `watch` stacks. This only selects that
 * dictionary row; the caller still grants, observes used/capacity, and cleans up.
 */
export function selectBagFiller(items, {preferId = 'watch'} = {}) {
  if (!Array.isArray(items)) return null;
  return items.find(item => item.id === preferId && item.retired !== true)
    ?? items.find(item => item.cat === 'valuable' && item.retired !== true && item.name) ?? null;
}

/**
 * Temporarily resolve a visible mobile item label through the read-only product
 * dictionary when the QA/DOM slot projection intentionally omits itemId.
 * This is a surface-level bridge, not a claim that the live snapshot returned
 * an ID; ambiguous or stale labels remain unobservable.
 */
export function resolveUniqueVisibleItem(items, label) {
  if (!Array.isArray(items) || typeof label !== 'string' || !label.trim())
    return {ok: false, item: null, reason: 'visible-item-label-unavailable'};
  const matches = items.filter(item => item && item.retired !== true && item.name === label.trim());
  if (matches.length !== 1) return {ok: false, item: null,
    reason: matches.length ? 'visible-item-label-ambiguous' : 'visible-item-label-unmapped'};
  return {ok: true, item: {id: matches[0].id, name: matches[0].name}, reason: null};
}

/** Parse a product-rendered stack count. An absent badge means a single item. */
export function parseVisibleStackCount(value) {
  if (value === null || value === undefined || String(value).trim() === '') return 1;
  const digits = String(value).replace(/,/g, '').match(/\d+/g);
  if (!digits?.length) return null;
  const count = Number(digits.join(''));
  return Number.isSafeInteger(count) && count > 0 ? count : null;
}

/** Sum visible product slots with one exact label; return null on a bad count. */
export function countVisibleItemLabel(slots, label) {
  if (!Array.isArray(slots) || typeof label !== 'string' || !label.trim()) return null;
  let total = 0;
  for (const slot of slots) {
    if (slot?.state !== 'filled' || slot.label !== label.trim()) continue;
    const count = parseVisibleStackCount(slot.count);
    if (!Number.isSafeInteger(count)) return null;
    total += count;
  }
  return Number.isSafeInteger(total) ? total : null;
}
