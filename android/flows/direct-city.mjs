/**
 * RN 04 direct Miami entry precondition (interface-only, no UI taps).
 *
 * Reuses the same shell-side chain proven for motel (`android/flows/direct-motel.mjs`):
 *   verifyBackend -> ensureAuthenticatedViaApi -> readIdentity -> normalizeRealmFromShell
 *   (profile.view/world.list/realm.join with authoritative epoch) -> prepareVerdictReceipt
 *   -> buildRealmSceneRoute(realm-scene=city) -> page.goto.
 *
 * Product source facts:
 *  - game/src/platform/hybrid/scenes.ts:4-8 maps `city -> roam` Unity asset.
 *  - game/src/net/realmScene.ts:1034-1038 reads `realm-scene`; `location` for city is
 *    auto MIAMI_ID (`:329`), so the route only needs resume=1&realm-scene=city&realm&epoch.
 *  - Server spawn manifest carries the account's vehicleUid (`room.ts:3216`), so a direct
 *    city entry commonly lands in the driver seat; on-foot normalization happens later.
 *
 * Layer: flows. No ADB/device ownership here; caller owns shell app, lease and evidence.
 */
import {verifyBackend, readIdentity, ensureAuthenticatedViaApi} from './account.mjs';
import {normalizeRealmFromShell, evaluateRealmNormalization} from './direct-motel.mjs';
import {prepareVerdictReceipt} from './verdict-receipt.mjs';
import {buildRealmSceneRoute} from './lenny-start.mjs';
import {sanitizeError, sanitizeErrorMessage} from '../framework/error-evidence.mjs';

export const CITY_REALM_SCENE = 'city';
export const CITY_LOC_ID = 'roam';

/**
 * Evaluate one live QA status snapshot after direct city navigation. Fails
 * closed when the same-realm binding, route readiness, city locId or player is
 * missing; `inVehicle` is recorded but NOT required (direct entry may land in
 * the account vehicle; open-area TP normalizes on-foot state afterwards).
 * @returns {{ok:boolean,status:string,reasons:string[],evidence:Object}}
 */
export function evaluateCityEntry(qaStatus, {realmId = null, cycleEpoch = null} = {}) {
  if (!qaStatus || qaStatus.ok !== true) {
    return {ok: false, status: 'oracle-invalid', reasons: ['qa-status-unavailable'],
      evidence: {locId: null, realmScene: null, player: null}};
  }
  const conn = qaStatus.connection ?? {};
  const scene = qaStatus.scene ?? {};
  const player = qaStatus.player ?? {};
  const reasons = [];
  if (typeof realmId === 'string' && realmId && conn.realmId !== realmId) reasons.push('realm-mismatch');
  if (Number.isFinite(cycleEpoch) && cycleEpoch > 0 && conn.realmEpoch !== cycleEpoch) reasons.push('epoch-mismatch');
  if (conn.routeReady !== true) reasons.push('route-not-ready');
  if (conn.realmScene !== CITY_REALM_SCENE) reasons.push('realm-scene-mismatch');
  if (scene.locId !== CITY_LOC_ID) reasons.push('loc-not-roam');
  if (player.present !== true || player.alive !== true) reasons.push('player-not-ready');
  const hasPos = [player.x, player.y, player.z].every(Number.isFinite);
  if (!hasPos) reasons.push('position-unexposed');
  return {
    ok: reasons.length === 0,
    status: reasons.length ? 'data-precondition' : 'verified',
    reasons,
    evidence: {
      locId: scene.locId ?? null,
      locKind: scene.locKind ?? null,
      realmScene: conn.realmScene ?? null,
      realmId: conn.realmId ?? null,
      realmEpoch: conn.realmEpoch ?? null,
      routeReady: conn.routeReady === true,
      player: hasPos ? {
        x: player.x, y: player.y, z: player.z,
        identity: player.identity ?? null,
        inVehicle: player.inVehicle === true,
        swimming: player.swimming === true,
        grounded: player.grounded === true,
        speed: Number.isFinite(player.speed) ? player.speed : null,
      } : null,
    },
  };
}

/**
 * One interface-only entry into Miami (roam) from the shell. Verifies the
 * shell is authenticated, normalizes the realm, prepares the verdict receipt
 * and navigates to the city resume route. Returns `{ok, stage, reason,
 * evidence, epoch}`; never throws for precondition failures.
 * @param {Object} args
 * @param {Object} args.app bound shell app (Playwright page + assertBound/close)
 * @param {Object} args.account android-exclusive account
 * @param {string} [args.targetRealm='5']
 * @param {boolean} [args.resume=true] `false` drops `resume=1` after force-stop
 *   so a stale hybrid checkpoint cannot drag Unity onto the state map.
 * @param {Object} [args.deps] injectable I/O for offline tests
 */
export async function enterCityDirectly({app, account, targetRealm = '5', resume = true, deps = {}} = {}) {
  const evidence = {targetRealm, auth: null, realm: null, verdict: null, route: null,
    documentLoaded: false, error: null};
  const fail = (stage, reason) => ({ok: false, stage, reason, evidence});
  if (!app?.page || typeof app.page.goto !== 'function') return fail('app', 'env-block: shell-app-required');
  if (!account || typeof account.openid !== 'string' || !account.openid) return fail('account', 'env-block: account-required');
  if (typeof targetRealm !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(targetRealm)) return fail('realm', 'env-block: target-realm-invalid');

  const vb = deps.verifyBackend ?? verifyBackend;
  const ri = deps.readIdentity ?? readIdentity;
  const authFn = deps.ensureAuthenticatedViaApi ?? ensureAuthenticatedViaApi;
  const normalize = deps.normalize ?? normalizeRealmFromShell;
  const verdict = deps.prepareVerdictReceipt ?? prepareVerdictReceipt;
  const build = deps.buildRoute ?? buildRealmSceneRoute;
  const goto = deps.goto ?? (url => app.page.goto(url, {waitUntil: 'domcontentloaded', timeout: 30000}));

  try {
    await vb(app);
    const auth = await authFn(app, account);
    evidence.auth = auth?.status ?? null;
    if ((await ri(app, account.openid)).status !== 'verified') return fail('identity', 'env-block: identity-unverified');
  } catch (error) {
    evidence.error = sanitizeError(error);
    return fail('auth', `env-block: shell-auth-${sanitizeErrorMessage(error)}`);
  }

  let norm;
  try { norm = await normalize(app, account, {targetRealm}); }
  catch (error) { evidence.error = sanitizeError(error); return fail('realm', 'env-block: realm-normalization-unavailable'); }
  const epoch = Number(norm?.epoch);
  const normEval = evaluateRealmNormalization(norm, {targetRealm});
  evidence.realm = normEval;
  if (!normEval.ok) return fail('realm', `env-block: realm-normalization-${normEval.reason}`);

  try {
    const receipt = await verdict(app, account);
    evidence.verdict = receipt?.status ?? null;
  } catch (error) {
    evidence.error = sanitizeError(error);
    return fail('verdict', 'env-block: verdict-receipt-unavailable');
  }

  let route;
  try {
    route = await build(app.page.url(), {realmScene: CITY_REALM_SCENE,
      realmId: targetRealm, cycleEpoch: Number.isInteger(epoch) && epoch > 0 ? epoch : normEval.epoch,
      resume});
  } catch (error) {
    evidence.error = sanitizeError(error);
    return fail('route', 'env-block: city-route-invalid');
  }
  evidence.route = new URL(route).search;
  try {
    await goto(route);
    evidence.documentLoaded = true;
  } catch (error) {
    evidence.error = sanitizeError(error);
    return fail('navigate', 'env-block: city-resume-navigation-failed');
  }
  return {ok: true, stage: 'done', reason: null, evidence, epoch: normEval.epoch};
}
