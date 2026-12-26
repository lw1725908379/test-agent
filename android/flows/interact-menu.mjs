/**
 * Shared, anchor-tolerant scene interaction gateway (flows layer, pure).
 *
 * PC practice (`test/flows/multi-option.mjs#readMenuModel`): the product menu
 * model (`loc.menuOf`) is authoritative; DOM only supplies disabled/visible
 * detail, and a DOM-only verdict is known to fail when an overlay hides rows
 * (experience ROW-093). Android QA publishes the same model as
 * `/__qa/ui hudMenu` (`qaReadonlyDiag.ts:388-399`, projected by
 * `device/qa-diag.mjs#projectQaUi`): `id/title/options[{id,targetId,text,
 * blocked,missingTool,hold,seconds}]`.
 *
 * Therefore: decide from the menu model, prefer the whitelisted product command
 * `ctl.interact {menu, option}` (`core/systems/controls.ts:184`, already used
 * interface-first by ROW-012-014), and only use a DOM rect for real touch when
 * a semantic row can be matched across several attribute spellings. A DOM
 * redesign then degrades to the product channel instead of blocking the case.
 * No device I/O here; callers inject ui/dom/overlay/touch.
 */
const str = v => typeof v === 'string' && v.trim() ? v.trim() : null;

/** Semantic attribute names a mobile interact row may use across UI revisions. */
export const INTERACT_ID_ATTRS = Object.freeze([
  'optionId', 'option', 'id', 'data-option-id', 'dataRnOption',
]);
export const INTERACT_COMPONENT_VALUES = Object.freeze([
  'scene-interact', 'scene-interact-list', 'scene-interact-row',
]);

/**
 * Authoritative option verdict from the QA menu model (never from DOM/text).
 * @returns {{ok,status,reasons,menuId,option,hold}}
 */
export function evaluateMenuOption(ui, {optionId = null, menuId = null, targetId = null} = {}) {
  const reasons = [];
  if (!ui || ui.ok !== true) return {ok: false, status: 'oracle-invalid',
    reasons: ['ui-unavailable'], menuId: null, option: null, hold: false};
  const menu = ui.hudMenu ?? null;
  if (!menu || !str(menu.id)) reasons.push('menu-unexposed');
  if (menuId && str(menu?.id) !== menuId) reasons.push(`menu-mismatch:${menu?.id ?? 'unknown'}`);
  const options = Array.isArray(menu?.options) ? menu.options : [];
  const option = str(optionId) ? options.find(o => str(o?.id) === optionId) ?? null : null;
  if (str(optionId) && !option) reasons.push(`option-unexposed:${optionId}`);
  if (option?.blocked) reasons.push(`option-blocked:${String(option.blocked).slice(0, 60)}`);
  if (option?.missingTool === true) reasons.push('option-missing-tool');
  if (targetId && option?.targetId && option.targetId !== targetId) reasons.push('option-target-mismatch');
  return {ok: reasons.length === 0, status: reasons.length
    ? (reasons[0].startsWith('option-') || reasons[0].startsWith('menu-') ? 'oracle-invalid' : 'data-precondition') : 'verified',
  reasons, menuId: str(menu?.id) ?? menuId ?? null, option, hold: option?.hold === true};
}

/** Read a semantic option id from one projected DOM row across attribute spellings. */
export function rowOptionId(item) {
  if (!item || typeof item !== 'object') return null;
  for (const key of INTERACT_ID_ATTRS) {
    const raw = str(item[key]);
    if (!raw) continue;
    if (raw.startsWith('[')) {
      try {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr) && typeof arr[1] === 'string') return arr[1];
      } catch { /* fall through */ }
    }
    return raw;
  }
  return null;
}

/**
 * Match a visible, rect-bearing DOM row by semantic id, not by a fixed class.
 * `drift` records what was observed so anchor changes are diagnosable.
 */
export function matchInteractItem(dom, {optionId = null, menuId = null, targetId = null} = {}) {
  const items = Array.isArray(dom?.interactItems) ? dom.interactItems : [];
  const seen = [];
  for (const item of items) {
    const id = rowOptionId(item);
    seen.push({id, state: item?.state ?? null, hasRect: Boolean(item?.rect)});
    if (!id || id !== optionId) continue;
    if (item.visible === false || !item.rect) continue;
    if (menuId && item.menuId && item.menuId !== menuId) continue;
    if (targetId && item.targetId && item.targetId !== targetId) continue;
    return {item, optionId: id, drift: {matchedBy: 'semantic-option-id', seen: seen.slice(0, 24)}};
  }
  return {item: null, optionId: null, drift: {matchedBy: null, seen: seen.slice(0, 24)}};
}

/**
 * Choose the execution channel. Product command is preferred (immune to DOM
 * changes); a matched semantic row enables real touch when required.
 */
export function resolveInteractChannel({ui = null, dom = null, optionId = null, menuId = null,
  targetId = null, preferTouch = false} = {}) {
  const verdict = evaluateMenuOption(ui, {optionId, menuId, targetId});
  if (!verdict.ok) return {ok: false, status: verdict.status, reasons: verdict.reasons,
    channel: null, menuId: verdict.menuId, option: verdict.option, hold: verdict.hold, drift: null};
  const matched = matchInteractItem(dom, {optionId, menuId: verdict.menuId, targetId});
  const channel = preferTouch && matched.item ? 'scene-touch' : 'product-command';
  return {ok: true, status: 'verified', reasons: [], channel,
    menuId: verdict.menuId, option: verdict.option, hold: verdict.hold,
    item: matched.item, drift: matched.drift};
}
