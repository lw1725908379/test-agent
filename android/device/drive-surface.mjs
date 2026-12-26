/**
 * Read-only CDP surface projection for the mobile driving HUD.
 *
 * Product oracles: `game/src/ui-mobile/touchui/slots.ts:102-153` registers
 * `steerL/steerR/steerBar/pedal` slots (`hud-steer`, `hud-drive-pedal-hit`);
 * `qaReadonlyDiag.ts` exposes `/__qa/ui.touchControls.stickRect` but NOT the
 * driving slots (real-device read: vehicleRect=null, interactRects=[]). This
 * module only READS geometry through a bounded CDP expression; it never injects
 * input, never writes game state and never matches display text for assertions.
 */
import {normalizeViewport, projectBrokerRect, brokerRectVisible} from './broker-ui.mjs';

/** Bounded, read-only DOM expression returning driving control slots with CSS rects. */
export const DRIVE_SURFACE_EXPRESSION = `(() => {
  const MAX = 32;
  const clean = (v, lim = 80) => String(v == null ? "" : v).replace(/\\s+/g, " ").trim().slice(0, lim);
  const viewport = {
    cssW: Math.max(0, Math.round(window.innerWidth || 0)),
    cssH: Math.max(0, Math.round(window.innerHeight || 0)),
    dpr: Number(window.devicePixelRatio) > 0 ? Number(window.devicePixelRatio) : 0,
  };
  const rectOf = el => {
    try {
      const r = el.getBoundingClientRect();
      if (!r || !(r.width > 1) || !(r.height > 1)) return null;
      return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
    } catch { return null; }
  };
  const controls = [];
  const nodes = [...document.querySelectorAll('[data-tctl], [class*="hud-steer"], [class*="hud-drive-pedal"], [class*="hud-drive-action"]')];
  for (const el of nodes) {
    const boxCss = rectOf(el);
    if (!boxCss || controls.length >= MAX) continue;
    const cls = typeof el.className === "string" ? el.className : "";
    controls.push({
      slot: clean(el.getAttribute("data-tctl") || el.getAttribute("data-rn-slot") || (cls.match(/hud-[a-z-]+/) || [""])[0], 60),
      label: clean(el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent, 60),
      boxCss,
    });
  }
  return { ok: true, viewport, controls };
})()`;

/** Project a raw drive-surface observation into bounded device-pixel rects. Pure. */
export function projectDriveSurface(raw) {
  if (!raw || raw.ok !== true) return null;
  const viewport = normalizeViewport(raw.viewport);
  if (!viewport) return null;
  const items = Array.isArray(raw.controls) ? raw.controls.slice(0, 32) : [];
  const controls = items.map((item, index) => {
    const rect = projectBrokerRect(item?.boxCss, viewport.dpr);
    return {
      index,
      slot: typeof item?.slot === 'string' ? item.slot.slice(0, 60) : null,
      label: typeof item?.label === 'string' ? item.label.slice(0, 60) : '',
      rect,
      visible: brokerRectVisible(rect, viewport),
    };
  });
  return {ok: true, viewport, controls};
}

/**
 * Select the semantic driving controls by slot/class tokens. Text labels are
 * info only; selection is by semantic slot token, never by localized text.
 * Pure and fail-closed on missing/disabled rects.
 */
export function selectDriveControls(surface) {
  const controls = Array.isArray(surface?.controls) ? surface.controls : [];
  const slot = name => controls.find(item => item?.visible && item?.rect && item.slot === name) ?? null;
  // Product `ui-mobile/touchui/slots.ts` emits data-tctl slots steerL/steerR/
  // throttle/brake/handbrake/leave (real-device CDP surface read 2026-12-22).
  const steerLeft = slot('steerL'), steerRight = slot('steerR');
  const throttle = slot('throttle'), brake = slot('brake');
  const handbrake = slot('handbrake'), leave = slot('leave');
  const ok = Boolean((steerLeft || steerRight) && throttle && brake);
  return {steerLeft, steerRight, throttle, brake, handbrake, leave, ok,
    reason: ok ? null : 'oracle-invalid: drive-controls-unexposed'};
}
