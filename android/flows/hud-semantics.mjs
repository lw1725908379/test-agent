/**
 * Mobile HUD/action semantics evaluators (flows layer, pure).
 *
 * Authority split:
 *  - Identity is read from the QA HTTP status interface: raw `/__qa/status`
 *    `player.faction` is set from `p.identity` (`location.ts syncPlayer`), and
 *    `projectQaStatus` exposes it as `player.identity` (civilian|criminal|police).
 *  - DOM snapshots (`device/scene-dom.mjs`) only supply UI semantics the QA
 *    interface lacks: touch-control `data-mode` (fire/mask/drop), weapon-slot
 *    `.locked` classes, tactical button `data-role`, and toast presence.
 * No display-text matching is used for pass/fail.
 */
export const IDENTITIES = Object.freeze(['civilian', 'criminal', 'police']);

/** Authoritative identity verdict from one projected QA status snapshot. */
export function evaluateIdentity(status, expected, {sceneId = null} = {}) {
  if (!status || status.ok !== true) {
    return {ok: false, status: 'oracle-invalid', reasons: ['status-unavailable'], identity: null, expected};
  }
  const identity = status.player?.identity ?? null;
  const reasons = [];
  if (!IDENTITIES.includes(identity)) reasons.push('identity-unexposed');
  if (sceneId && status.scene?.locId !== sceneId) reasons.push('scene-mismatch');
  if (reasons.length) {
    return {ok: false, status: 'oracle-invalid', reasons, identity, expected};
  }
  return {
    ok: identity === expected,
    status: identity === expected ? 'verified' : 'biz-fail',
    reasons: identity === expected ? [] : [`identity-${identity}`],
    identity,
    expected,
  };
}

/**
 * Classify mobile HUD semantics from a projected DOM snapshot:
 *  - fire control `data-mode`: 'mask' only for civilian & canMaskUp & !safeZone;
 *    'drop' while carrying cargo; 'fire' for criminal/police.
 *  - weapon slots `.locked`: every slot gets locked for civilian (`hud.ts:1685`).
 *  - tactical action button `data-role`: cop / crim / mask(civilian in car) / lower.
 * Returns `signal` = civilian | criminal | police | null (null = ambiguous/unexposed).
 */
export function classifyHudSemantics(dom) {
  if (!dom || dom.ok !== true) {
    return {ok: false, reason: 'dom-unavailable', reasons: ['dom-unavailable'], signal: null, fireMode: null,
      weaponSlots: {count: 0, lockedCount: 0, emptyCount: 0, allLocked: null, anyUnlocked: null},
      tacticalRole: null, tacticalVisible: false};
  }
  const fire = (dom.controls ?? []).find(c => c.id === 'fire' && c.visible !== false) ?? null;
  const fireMode = fire?.mode ?? null;
  const slots = Array.isArray(dom.weaponSlots) ? dom.weaponSlots : [];
  const count = slots.length;
  const lockedCount = slots.filter(s => s.locked === true).length;
  const emptyCount = slots.filter(s => s.empty === true).length;
  const allLocked = count > 0 ? lockedCount === count : null;
  const anyUnlocked = count > 0 ? lockedCount < count : null;
  const tac = dom.tacticalAction ?? {};
  const tacticalVisible = tac.present === true && tac.hidden === false;
  const tacticalRole = tacticalVisible ? (tac.role ?? null) : null;
  let signal = null;
  const reason = [];
  if (tacticalRole === 'cop') signal = 'police';
  else if (tacticalRole === 'crim' || tacticalRole === 'lower' || tacticalRole === 'siren') signal = 'criminal';
  else if (tacticalRole === 'mask') signal = 'civilian';
  else if (fireMode === 'mask' && allLocked === true) signal = 'civilian';
  else if (fireMode === 'drop' && allLocked === true) signal = 'civilian';
  else if ((fireMode === 'fire' || fireMode === 'drop') && allLocked === false) signal = 'criminal';
  else reason.push('hud-identity-signal-ambiguous');
  if (!fire) reason.push('fire-control-unexposed');
  if (count === 0) reason.push('weapon-slots-unexposed');
  return {
    ok: reason.length === 0,
    reason: reason[0] ?? null,
    reasons: reason,
    signal,
    fireMode,
    fire: fire ? {total: fire.rect ? {w: fire.rect.w, h: fire.rect.h} : null, disabled: fire.disabled === true} : null,
    weaponSlots: {count, lockedCount, emptyCount, allLocked, anyUnlocked,
      selectedCount: slots.filter(s => s.selected === true).length},
    tacticalRole, tacticalVisible,
    roleChips: (dom.buffs ?? []).filter(b => /role/.test(b.className || '')).map(b => b.ariaLabel || b.title || ''),
    fieldRole: dom.fieldRole || null,
  };
}

/**
 * Verify HUD semantics agree with an authoritative identity expectation.
 * Hard identity decisions must still come from evaluateIdentity(status).
 */
export function evaluateHudIdentity(dom, expected) {
  const semantics = classifyHudSemantics(dom);
  if (!semantics.ok) {
    return {ok: false, status: 'oracle-invalid', reasons: Array.isArray(semantics.reasons) && semantics.reasons.length ? semantics.reasons : ['hud-semantics-unavailable'], semantics};
  }
  const ok = semantics.signal === expected;
  return {
    ok,
    status: ok ? 'verified' : 'biz-fail',
    reasons: ok ? [] : [`hud-signal-${semantics.signal ?? 'null'}`],
    semantics,
  };
}

/** Extract the QA `/__qa/ui` action projection (maskUp / hold casts). */
export function readQaAction(ui) {
  if (!ui || ui.ok !== true) return null;
  return ui.action && typeof ui.action === 'object' ? ui.action : null;
}

/** Is a maskUp action currently active in the QA UI snapshot? */
export function isMaskUpActive(ui) {
  const action = readQaAction(ui);
  return Boolean(action && action.active === true && action.kind === 'maskUp');
}

/** Evaluate maskUp entry: active + kind + duration threshold (product MASK_UP_SEC=3). */
export function evaluateMaskUpActive(ui, {minDurSec = 1.5} = {}) {
  const action = readQaAction(ui);
  if (!action) return {ok: false, status: 'oracle-invalid', reasons: ['qa-action-unexposed'], action: null};
  const kind = action.kind ?? null;
  const dur = Number.isFinite(action.dur) ? action.dur : null;
  const reasons = [];
  if (action.active !== true) reasons.push('action-not-active');
  if (kind !== 'maskUp') reasons.push('action-kind-not-maskup');
  if (dur === null || dur < minDurSec) reasons.push('maskup-duration-too-short');
  return {ok: reasons.length === 0, status: reasons.length ? 'biz-fail' : 'verified', reasons, action};
}

/** True when no timed action is active (action cleared / never started). */
export function isActionIdle(ui) {
  const action = readQaAction(ui);
  if (!action) return null;
  return action.active === false && (action.kind === null || action.kind === undefined);
}

/** Evaluate the HUD action-progress DOM component visibility. */
export function evaluateHudActionDom(dom, {expectOn = false} = {}) {
  if (!dom || dom.ok !== true) return {ok: false, status: 'oracle-invalid', reasons: ['dom-unavailable']};
  const on = dom.action?.on === true;
  return {
    ok: on === expectOn,
    status: on === expectOn ? 'verified' : 'biz-fail',
    reasons: on === expectOn ? [] : [`hud-action-on-${on}`],
    action: dom.action ?? null,
  };
}

/** Find an enabled primary hint-card button from a projected DOM snapshot. */
export function findHintCardPrimary(dom) {
  const card = dom?.hintCard;
  if (!card?.present || !card.visible) return null;
  const buttons = Array.isArray(card.buttons) ? card.buttons : [];
  const enabled = buttons.filter(b => b && b.visible !== false && b.disabled !== true && b.rect);
  const primary = enabled.filter(b => b.kind === 'primary' || /rn-action-primary/.test(b.className || ''));
  const signalRed = value => {
    const m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*[,/]\s*([\d.]+))?\s*\)$/i.exec(String(value || '').trim());
    if (!m) return false;
    const [, r, g, b, a] = m;
    return Math.abs(Number(r) - 207) <= 4 && Number(g) <= 4 && Math.abs(Number(b) - 50) <= 4 && (a === undefined || Number(a) >= 0.95);
  };
  return primary.find(b => signalRed(b.bgColor)) ?? primary[0] ?? enabled[0] ?? null;
}

/** Find one projected touch control by id (visible, with rect). */
export function findControl(dom, id) {
  if (!dom || dom.ok !== true) return null;
  return (dom.controls ?? []).find(c => c.id === id && c.visible !== false && c.rect) ?? null;
}

/** Find one visible projected scene-interact row by option id or aria label substring. */
export function findInteractItem(dom, {optionId = null, include = null} = {}) {
  if (!dom || dom.ok !== true) return null;
  const items = (dom.interactItems ?? []).filter(i => i.visible !== false && i.rect);
  if (optionId) return items.find(i => i.option === optionId) ?? items.find(i => i.optionId === optionId) ?? null;
  if (include) return items.find(i => String(i.optionId || '').includes(include)) ?? null;
  return items[0] ?? null;
}
