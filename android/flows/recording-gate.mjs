/**
 * Game-footage recording gate for Android runs (flow layer, no device IO).
 *
 * Runner polls dumpsys Activity plus this payload (written by city-case-runtime
 * from QA `/__qa/status`). Record only HybridUnityActivity with loading hidden
 * and 3D world ready so agent-diagnosis video skips shell/login/loading.
 */
export const GAME_ACTIVITY_SUFFIX = '/com.forgeax.packager.chromium.HybridUnityActivity';

/**
 * Decide whether the current frame is in-game footage worth keeping.
 * Missing loading/world fields stay null and do not pause (activity-only);
 * explicit false pauses (loading overlay / world not ready).
 */
export function evaluateGameFootage({
  topActivity = null,
  packageName = '',
  loadingHidden = null,
  host3dWorldReady = null,
} = {}) {
  const reasons = [];
  const unity = typeof packageName === 'string' && packageName
    ? `${packageName}${GAME_ACTIVITY_SUFFIX}` : null;
  if (!unity || topActivity !== unity) reasons.push('not-unity-foreground');
  if (loadingHidden === false) reasons.push('loading-visible');
  if (host3dWorldReady === false) reasons.push('world-not-ready');
  return {recordable: reasons.length === 0, reasons};
}

/**
 * Compact gate file body for the run dir. Never includes serial/openid.
 */
export function recordingGatePayload(status = null, extra = {}) {
  const host = status?.host && typeof status.host === 'object' ? status.host : {};
  const hybrid = host.hybrid && typeof host.hybrid === 'object' ? host.hybrid : {};
  const loadingHidden = extra.loadingHidden !== undefined ? extra.loadingHidden
    : (typeof host.loadingHidden === 'boolean' ? host.loadingHidden : null);
  const host3dWorldReady = extra.host3dWorldReady !== undefined ? extra.host3dWorldReady
    : (typeof hybrid.host3dWorldReady === 'boolean' ? hybrid.host3dWorldReady : null);
  return {
    schemaVersion: 1,
    loadingHidden,
    host3dWorldReady,
    locId: extra.locId ?? status?.scene?.locId ?? null,
    reason: extra.reason ?? null,
  };
}
