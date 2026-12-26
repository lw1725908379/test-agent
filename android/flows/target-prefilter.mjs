/**
 * Read-only pre-TP target prefilter & candidate ranker (flows layer, pure).
 *
 * Purpose: filter and prioritize live `/__qa/entities` candidates BEFORE issuing
 * Admin teleports so specs TP accurately (ideally 1 shot) instead of blind-TPing
 * to every nearby door or container.
 *
 * Boundary (strict):
 * - Targeting ONLY, never a business oracle. Static files cannot observe runtime
 *   mutations (already-unlocked doors, looted containers), so callers must still
 *   validate the live `/__qa/stand` and `/__qa/ui` menu after TP.
 * - Graceful fallback: if static product files are absent or drift from the live
 *   server, rankers fall back to live distance / id heuristics rather than
 *   returning an empty list.
 */
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Lock ids owned by heist terminals rather than door key menus (drops.ts:839,892). */
export const HEIST_LOCK_IDS = Object.freeze(new Set(['vault_bank', 'vault_gold', 'vault_armory']));

/** In-process cache keyed by resolved product root so large gen JSON is parsed once. */
const staticLocksCache = new Map();

/** Strip the `door:` interactable prefix to match `miami-gameplay.gen.json` door ids. */
export function bareDoorId(id) {
  return typeof id === 'string' && id.startsWith('door:') ? id.slice(5) : String(id ?? '');
}

/**
 * Load and cache static door locks (`miami-gameplay.gen.json`) and grantable key
 * lock ids (`shared/dictionaries/items-weapons.json`). Returns `null` on any I/O
 * or parse failure so callers can degrade cleanly to live heuristics.
 * @param {{productRoot?:string|null,forceReload?:boolean}} [options]
 * @returns {{locks:Map<string,string>,breakable:Map<string,boolean>,keyLocks:Set<string>}|null}
 */
export function readProductStaticLocks({productRoot = null, forceReload = false} = {}) {
  const root = path.resolve(productRoot || process.env.RN_ANDROID_PRODUCT_ROOT
    || path.resolve(androidRoot, '..', '..', 'redname'));
  if (!forceReload && staticLocksCache.has(root)) return staticLocksCache.get(root);
  try {
    const gen = JSON.parse(readFileSync(
      path.join(root, 'game', 'src', 'core', 'locations', 'miami-gameplay.gen.json'), 'utf8'));
    const dict = JSON.parse(readFileSync(
      path.join(root, 'shared', 'dictionaries', 'items-weapons.json'), 'utf8'));
    const table = dict?.items ?? dict;
    const dictItems = Array.isArray(table) ? table
      : table && typeof table === 'object' ? Object.entries(table).map(([id, item]) => ({id, ...(item ?? {})})) : [];
    const keyLocks = new Set(dictItems
      .filter(item => item && item.retired !== true && typeof item.key?.opens === 'string')
      .map(item => item.key.opens));
    const locks = new Map();
    const breakable = new Map();
    for (const door of gen?.doors ?? []) {
      if (typeof door?.id !== 'string' || !door.id) continue;
      if (typeof door.lock === 'string' && door.lock) locks.set(door.id, door.lock);
      if (typeof door.breakable === 'boolean') breakable.set(door.id, door.breakable);
    }
    const parsed = {locks, breakable, keyLocks};
    staticLocksCache.set(root, parsed);
    return parsed;
  } catch {
    staticLocksCache.set(root, null);
    return null;
  }
}

/** Check whether a static lock string matches the requested door-targeting mode. */
function lockMatchesMode(lock, keyLocks, mode) {
  if (!lock || lock === 'police_holding' || HEIST_LOCK_IDS.has(lock)) return false;
  if (mode === 'ordinary-locked') return lock === 'ordinary';
  if (mode === 'any-locked') return true;
  // Default 'key-locked': non-ordinary lock backed by a grantable key item.
  return lock !== 'ordinary' && keyLocks.has(lock);
}

/** Distance comparator for live QA entity candidates. */
function compareByDistance(a, b) {
  const da = Number.isFinite(a?.dist2d) ? a.dist2d : Number.MAX_SAFE_INTEGER;
  const db = Number.isFinite(b?.dist2d) ? b.dist2d : Number.MAX_SAFE_INTEGER;
  return da - db || String(a?.id ?? '').localeCompare(String(b?.id ?? ''));
}

/**
 * Rank live door candidates before TP. Uses static product door locks when
 * available and falls back to id heuristics if static data is missing or yields
 * no matches (e.g. server/repo drift).
 * @param {object[]} candidates live `door` interactables from `/__qa/entities`
 * @param {{mode?:'key-locked'|'ordinary-locked'|'any-locked',doorData?:object|null,max?:number,fallbackMax?:number}} [options]
 * @returns {{source:'static-lock-map'|'heuristic-fallback',ordered:Array<{target:object,lock:string|null}>}}
 */
export function rankDoorCandidates(candidates, {
  mode = 'key-locked', doorData = undefined, max = 3, fallbackMax = 8,
} = {}) {
  const list = Array.isArray(candidates) ? candidates.filter(item => item && typeof item.id === 'string') : [];
  const data = doorData === undefined ? readProductStaticLocks() : doorData;
  if (data?.locks instanceof Map && data?.keyLocks instanceof Set) {
    const matched = list
      .map(target => ({target, lock: data.locks.get(bareDoorId(target.id)) ?? null}))
      .filter(row => lockMatchesMode(row.lock, data.keyLocks, mode))
      .sort((a, b) => compareByDistance(a.target, b.target))
      .slice(0, Math.max(1, max));
    if (matched.length > 0) return {source: 'static-lock-map', ordered: matched};
  }
  const priorityOf = target => {
    if (mode === 'ordinary-locked') return /RoomKey|VipKey|vault|armory_door/i.test(target.id) ? 2 : 0;
    return /RoomKey|VipKey/i.test(target.id) ? 0
      : /cellar|staff|office|gallery|police/i.test(target.id) ? 1
      : /vault|armory_door/i.test(target.id) ? 3 : 2;
  };
  const fallback = [...list]
    .sort((a, b) => priorityOf(a) - priorityOf(b) || compareByDistance(a, b))
    .slice(0, Math.max(1, fallbackMax))
    .map(target => ({target, lock: null}));
  return {source: 'heuristic-fallback', ordered: fallback};
}

/**
 * Filter and rank live container/interactable candidates before TP using live
 * `/__qa/entities` attributes (locked flag, floor delta, id preferences, dist2d).
 * @param {object[]} candidates live interactables/containers
 * @param {{excludeLocked?:boolean,maxDy?:number|null,playerY?:number|null,preferPattern?:RegExp|null,avoidPattern?:RegExp|null,max?:number}} [options]
 * @returns {object[]} ordered subset ready for bounded TP probing
 */
export function rankInteractCandidates(candidates, {
  excludeLocked = false, maxDy = null, playerY = null,
  preferPattern = null, avoidPattern = null, max = 12,
} = {}) {
  const list = Array.isArray(candidates) ? candidates.filter(item => item && typeof item.id === 'string') : [];
  const filtered = list.filter(item => {
    if (excludeLocked && item.locked === true) return false;
    if (Number.isFinite(maxDy) && Number.isFinite(playerY) && Number.isFinite(item.y)) {
      if (Math.abs(item.y - playerY) > maxDy) return false;
    }
    return true;
  });
  const tierOf = item => {
    const avoided = avoidPattern instanceof RegExp && avoidPattern.test(item.id);
    const preferred = preferPattern instanceof RegExp && preferPattern.test(item.id);
    if (preferred && !avoided) return 0;
    if (!avoided) return 1;
    return 2;
  };
  return [...filtered]
    .sort((a, b) => tierOf(a) - tierOf(b) || compareByDistance(a, b))
    .slice(0, Math.max(1, max));
}

/** Fallback cargo-van dimensions mirroring `miami-cashout-fixtures.json` (2.2 x 5.1 m). */
const FALLBACK_VAN_SPEC = Object.freeze({width: 2.2, depth: 5.1});

/** In-process cache for the cashout cargo-van fixture dimensions. */
const vanSpecCache = new Map();

/**
 * Read the Miami cashout cargo-van dimensions (`width`/`depth`) from product
 * fixtures so smuggler stands can be computed at the rear cargo door. Falls back
 * to the documented 2.2 x 5.1 m fixture values when the file is unavailable.
 * @param {{productRoot?:string|null,forceReload?:boolean}} [options]
 * @returns {{width:number,depth:number}}
 */
export function readCashoutVanSpec({productRoot = null, forceReload = false} = {}) {
  const root = path.resolve(productRoot || process.env.RN_ANDROID_PRODUCT_ROOT
    || path.resolve(androidRoot, '..', '..', 'redname'));
  if (!forceReload && vanSpecCache.has(root)) return vanSpecCache.get(root);
  let spec = {...FALLBACK_VAN_SPEC};
  try {
    const fixtures = JSON.parse(readFileSync(
      path.join(root, 'game', 'src', 'core', 'locations', 'miami-cashout-fixtures.json'), 'utf8'));
    const van = fixtures?.['cashout-cargo-van'];
    if (Number.isFinite(van?.width) && Number.isFinite(van?.depth)) {
      spec = {width: van.width, depth: van.depth, ...(van.rearDoor ? {rearDoor: van.rearDoor} : {})};
    }
  } catch { /* keep documented fallback dimensions */ }
  vanSpecCache.set(root, spec);
  return spec;
}

/**
 * Compute a stand point at a Miami smuggler van's rear cargo door. Product gates
 * foot service to this zone (`miamiCashout.ts atCargoDoor`: along <= -(depth/2-0.30),
 * |across| <= width/2+0.80); generic QA stands on the van flank never spawn a menu.
 * @param {{x:number,y?:number,z:number,yaw?:number}} target live smuggler interactable
 * @param {{spec?:{width:number,depth:number}|null,behindM?:number,acrossM?:number}} [options]
 * @returns {{x:number,y:number,z:number,yaw:number,along:number,across:number}|null}
 */
export function cargoDoorPoint(target, {spec = null, behindM = 1.0, acrossM = 0} = {}) {
  if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.z)) return null;
  const dims = spec ?? readCashoutVanSpec();
  const yaw = Number.isFinite(target.yaw) ? target.yaw : 0;
  const along = -(dims.depth / 2 + behindM);
  const across = acrossM;
  return {
    x: target.x + Math.sin(yaw) * along + Math.cos(yaw) * across,
    y: Number.isFinite(target.y) ? target.y : 0,
    z: target.z + Math.cos(yaw) * along - Math.sin(yaw) * across,
    yaw, along, across,
  };
}

/** Mirror of product `atCargoDoor` zone test for a candidate stand point. */
export function isAtCargoDoor(point, target, {spec = null} = {}) {
  if (!point || !target || !Number.isFinite(point.x) || !Number.isFinite(point.z)
      || !Number.isFinite(target.x) || !Number.isFinite(target.z)) return false;
  const dims = spec ?? readCashoutVanSpec();
  const yaw = Number.isFinite(target.yaw) ? target.yaw : 0;
  const dx = point.x - target.x;
  const dz = point.z - target.z;
  const along = dx * Math.sin(yaw) + dz * Math.cos(yaw);
  const across = dx * Math.cos(yaw) - dz * Math.sin(yaw);
  return along <= -(dims.depth / 2 - 0.30) && Math.abs(across) <= dims.width / 2 + 0.80;
}
