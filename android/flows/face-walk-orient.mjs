/**
 * Walk-facing adapter (flows layer, dependency-injected).
 *
 * Reuses the mature facing stage (`flows/face-action-stage.mjs` +
 * `flows/face-action.mjs` + `device/face-adapter.mjs`) to turn the camera (and
 * with snappy turn, the character body) toward a fixed world lookahead point
 * on the current walk route. The walk controller invokes it only between
 * touch holds (finger up), so the same single-pointer channel can perform the
 * bounded right-half drags. No game state, yaw or GM command is written: the
 * only side effects are the injected real touch drags, read-only QA reads and
 * evidence records. The synthetic route target has no HUD interaction; real
 * same-session scene/player/camera proofs still gate every sample through
 * `buildFaceReadSample` + `evaluateFaceRead`.
 */
import {buildRouteFaceStand, FACE_ROUTE_TARGET_ID} from '../device/face-adapter.mjs';
import {runFaceActionStage, FACE_STAGE_OPTIONS} from './face-action-stage.mjs';

/** Facing policy for route orientation: same tolerances, larger drag budget for turns. */
export const WALK_ORIENT_OPTIONS = Object.freeze({
  ...FACE_STAGE_OPTIONS,
  maxTotalDragPx: 1200,
  maxDurationMs: 15000,
});

/**
 * Create an orient adapter for `runQaWalkToTarget({orient})`.
 *
 * Required injected deps: `qaChannel` (`get(route)` read-only), `observeSurface`,
 * `screen` ({widthPx,heightPx}), `expectedOpenid`, `clock` (monotonic ms) and
 * `record` (sanitized evidence sink). `onStage(stage, meta)` is optional.
 * The returned `orient({target, touch, signal})` builds one synthetic lookahead
 * stand at `target.{x,z}`, runs the shared face stage and returns its stage
 * result (`{ok, reason, flow, surface, ...}`); it never returns `ok:true`
 * without verified camera+actor alignment and touch release.
 */
export function createWalkOrientAdapter({
  qaChannel, observeSurface, screen, expectedOpenid, environmentVerified = false,
  clock, record, options = {}, signal = null, targetId = FACE_ROUTE_TARGET_ID, onStage = null,
} = {}) {
  if (!qaChannel || typeof qaChannel.get !== 'function' || typeof observeSurface !== 'function' ||
      !screen || !Number.isSafeInteger(screen.widthPx) || !Number.isSafeInteger(screen.heightPx) ||
      typeof expectedOpenid !== 'string' || !expectedOpenid ||
      typeof clock !== 'function' || typeof record !== 'function' ||
      typeof targetId !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(targetId))
    throw new Error('env-block: face-walk-orient-arguments-invalid');
  if (onStage !== null && typeof onStage !== 'function')
    throw new Error('env-block: face-walk-orient-arguments-invalid');
  let calls = 0;
  return async function orient({target, touch, signal: stepSignal} = {}) {
    if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.z) ||
        !touch || typeof touch.drag !== 'function' || typeof touch.release !== 'function')
      throw new Error('env-block: face-walk-orient-arguments-invalid');
    const rawStand = buildRouteFaceStand({targetId, x: target.x, z: target.z});
    if (rawStand.ok !== true) throw new Error('oracle-invalid: face-route-target-invalid');
    const readRaw = async () => {
      const [rawHost, rawStatus] = await Promise.all([
        qaChannel.get('/__qa/host'),
        qaChannel.get('/__qa/status'),
      ]);
      return {rawHost, rawStatus, rawStand};
    };
    calls += 1;
    const stage = await runFaceActionStage({
      readRaw,
      observeSurface,
      touch: {
        drag: (spec, opts) => touch.drag(spec, opts),
        release: () => touch.release(),
      },
      clock,
      record: event => record({...event, phase: 'walk-orient', call: calls}),
      screen,
      expectedOpenid,
      environmentVerified: environmentVerified === true,
      signal: stepSignal ?? signal,
      targetId,
      options: {...WALK_ORIENT_OPTIONS, ...options},
    });
    const meta = {call: calls, target: {x: target.x, z: target.z}};
    if (typeof onStage === 'function') {
      try { await onStage(stage, meta); } catch { /* evidence hook must not change control flow */ }
    }
    return stage;
  };
}
