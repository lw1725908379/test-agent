/**
 * Shared Android police-desk flow for RN-038..RN-044 (07 警察执勤与执法).
 *
 * Layer: flows. Pure helpers (menu/equip/duty evaluators) plus IO-bound
 * helpers that only use injected runtime capabilities. Every business action
 * is a real Android touch; GM is never used here (specs own GM setup/cleanup).
 *
 * Product evidence (read-only D:/codes/redname):
 * - `core/systems/police/index.ts:2544-2594` deskOptions + registerInteraction("policedesk"):
 *   rows duty/equip/salary/stash/speak, blocked strings, duty -> policeEquip (civilian)
 *   or policeDuty end confirm (police); salary -> openBox(`policeSalary:<id>`).
 * - `core/data/police.ts:222-251` CHEST_NOT_EMPTY_TEXT / CIVILIAN_ONLY_TEXT /
 *   NO_SALARY_TEXT / TALK_REFUSED_TEXT / DUTY_REWARDS_TITLE.
 * - `ui-components/mobile/police/police-equip-view/index.ts:288-295` data-rn-component
 *   police-equip-view + `.rn-pev-action-slot[data-action-kind]` primary confirm;
 *   `police-duty-dialog/dutyDialog.ts:62` data-rn-component police-duty-dialog with
 *   confirm-dialog `[data-confirm-action="ok"|"cancel"]`.
 * - `ui-components/mobile/police/bribe-offer-list/card.ts:169` data-rn-component
 *   bribe-offer + `[data-bribe-action="accept"|"reject"]`.
 * - `core/systems/police/index.ts:2620-2690` police_prisoner (逮捕 use) / police_cuffed
 *   (处理行贿 bribe / 送监 jail).
 */

const POLICE_DESK_KIND = 'policedesk';

/** Desk row ids and the product's blocked strings we assert on (ids only, never text). */
export const DESK_ROWS = Object.freeze(['duty', 'equip', 'salary', 'stash', 'speak']);

/**
 * Pick the nearest live, enabled police desk from a projected entity snapshot.
 * @param {object} entities `/__qa/entities` projection
 * @param {{max?:number}} [options]
 * @returns {object|null} candidate with id/kind/x/y/z/radius
 */
export function selectPoliceDesk(entities, {max = 6} = {}) {
  if (entities?.ok !== true || !Array.isArray(entities.interactables)) return null;
  const rows = entities.interactables
    .filter(item => item && item.kind === POLICE_DESK_KIND && item.enabled === true && item.hidden !== true)
    .filter(item => typeof item.id === 'string' && item.id && [item.x, item.y, item.z].every(Number.isFinite))
    .sort((a, b) => (a.dist2d ?? Number.MAX_SAFE_INTEGER) - (b.dist2d ?? Number.MAX_SAFE_INTEGER));
  return rows.slice(0, Math.max(1, max))[0] ?? null;
}

/**
 * Evaluate the projected desk menu against the expected business shape.
 * Text is never used for pass/fail; only option ids + blocked presence.
 * @param {object} ui projected `/__qa/ui`
 * @param {{expect:{duty?:'start'|'end', salary?:boolean, equip?:boolean}}} options
 * @returns {{ok:boolean,status:string,reasons:string[],menu:object|null,options:object[]}}
 */
export function evaluateDeskMenu(ui, {expect = {}} = {}) {
  const menu = ui?.ok === true ? ui.hudMenu : null;
  if (!menu || !Array.isArray(menu.options)) {
    return {ok: false, status: 'oracle-invalid', reasons: ['desk-menu-unexposed'], menu: null, options: []};
  }
  const options = menu.options.map(option => ({
    id: String(option?.id ?? ''),
    blocked: typeof option?.blocked === 'string' && option.blocked ? option.blocked : null,
  }));
  const byId = id => options.find(option => option.id === id) ?? null;
  const reasons = [];
  const duty = byId('duty');
  if (!duty) reasons.push('duty-row-missing');
  else if (expect.duty === 'start' && duty.blocked) reasons.push('duty-blocked');
  else if (expect.duty === 'end' && duty.blocked) reasons.push('end-duty-blocked');
  if (expect.salary === true) {
    const salary = byId('salary');
    if (!salary) reasons.push('salary-row-missing');
    else if (salary.blocked) reasons.push('salary-blocked');
  }
  if (expect.salary === false) {
    const salary = byId('salary');
    if (salary && !salary.blocked) reasons.push('salary-not-blocked');
  }
  if (expect.equip === true && !byId('equip')) reasons.push('equip-row-missing');
  if (expect.equip === false && byId('equip')) reasons.push('equip-row-visible-while-off-duty');
  return {ok: reasons.length === 0, status: reasons.length ? 'biz-fail' : 'verified', reasons, menu, options};
}

/**
 * Evaluate a blocked desk row (RN-044): the row must exist, be blocked, and a
 * real touch must not open any police panel. `panelsBefore/After` come from the
 * projected DOM panelIds.
 */
export function evaluateBlockedDeskRow({option, panelsBefore = [], panelsAfter = []} = {}) {
  if (!option || typeof option.id !== 'string') {
    return {ok: false, status: 'oracle-invalid', reason: 'desk-option-unexposed'};
  }
  if (!option.blocked) return {ok: false, status: 'biz-fail', reason: 'desk-option-not-blocked'};
  const policePanels = ['policeEquip', 'policeDuty', 'policedesk', 'dialogue', 'loot'];
  const opened = panelsAfter.filter(id => policePanels.includes(id) && !panelsBefore.includes(id));
  if (opened.length) return {ok: false, status: 'biz-fail', reason: `blocked-row-opened-${opened[0]}`};
  return {ok: true, status: 'verified', reason: null, blocked: option.blocked};
}

/**
 * Evaluate the police equip panel (RN-038/RN-039): a preset card must be
 * selectable and the primary confirm must be tappable.
 */
export function evaluateEquipPanel(dom, {preset = null} = {}) {
  const panel = dom?.ok === true ? dom.policeEquip : null;
  if (!panel || !Array.isArray(panel.cards) || panel.cards.length === 0) {
    return {ok: false, status: 'oracle-invalid', reasons: ['police-equip-view-unexposed'], card: null, confirm: null};
  }
  const selectable = item => !item.locked && Boolean(item.selectRect);
  const card = (preset ? panel.cards.find(item => item.preset === preset && selectable(item)) : null)
    ?? panel.cards.find(selectable) ?? null;
  if (!card) return {ok: false, status: 'data-precondition', reasons: ['no-selectable-preset'], card: null, confirm: null};
  const confirm = (panel.actions ?? []).find(action => action.kind === 'primary' && action.rect) ?? null;
  if (!confirm) return {ok: false, status: 'oracle-invalid', reasons: ['equip-confirm-unexposed'], card, confirm: null};
  if (confirm.disabled === true) return {ok: false, status: 'data-precondition', reasons: ['equip-confirm-disabled'], card, confirm};
  return {ok: true, status: 'verified', reasons: [], card, confirm};
}

/** Evaluate the police duty confirm dialog (RN-039/RN-042). */
export function evaluateDutyDialog(dom) {
  const panel = dom?.ok === true ? dom.policeDuty : null;
  if (!panel) return {ok: false, status: 'oracle-invalid', reason: 'police-duty-dialog-unexposed'};
  if (!panel.confirm?.rect) return {ok: false, status: 'oracle-invalid', reason: 'duty-confirm-unexposed'};
  if (!panel.cancel?.rect) return {ok: false, status: 'oracle-invalid', reason: 'duty-cancel-unexposed'};
  if (panel.confirm.disabled === true) return {ok: false, status: 'biz-fail', reason: 'duty-confirm-disabled', panel};
  return {ok: true, status: 'verified', reason: null, panel};
}

/**
 * Parse the duty dialog's own earnings readout (product `.rn-pduty-earnings`).
 * This is the only Android-visible surface of `shift.earnings`.
 */
export function parseDutyEarnings(text) {
  if (typeof text !== 'string') return null;
  const match = text.replace(/,/g, '').match(/(-?\d+(?:\.\d+)?)\s*([kKmMbB])?/);
  if (!match) return null;
  const scale = ({k: 1_000, m: 1_000_000, b: 1_000_000_000}[String(match[2] ?? '').toLowerCase()] ?? 1);
  const value = Math.round(Number(match[1]) * scale);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Evaluate a cuffed criminal's bribe-offer card (RN-041). Rejecting must keep
 * the offer open and the suspect cuffed; accepting must close it.
 */
export function evaluateBribeOffer(dom, {expect = 'reject'} = {}) {
  const panel = dom?.ok === true ? dom.bribeOffers : null;
  const offer = panel?.offers?.[0] ?? null;
  if (!offer) return {ok: false, status: 'oracle-invalid', reason: 'bribe-offer-unexposed'};
  if (expect === 'reject') {
    if (!offer.rejectRect) return {ok: false, status: 'oracle-invalid', reason: 'bribe-reject-unexposed'};
    return {ok: true, status: 'verified', reason: null, offer};
  }
  if (!offer.acceptRect) return {ok: false, status: 'oracle-invalid', reason: 'bribe-accept-unexposed'};
  if (offer.acceptDisabled === true) return {ok: false, status: 'data-precondition', reason: 'bribe-accept-disabled', offer};
  return {ok: true, status: 'verified', reason: null, offer};
}

/**
 * Evaluate a police salary reward box after claiming (RN-042).
 * `claimSalary` pays into deposit when the bank is open, otherwise cash
 * (`police/index.ts:420-453`). Either surface increasing is a valid receipt.
 */
export function evaluateSalaryClaim({panelOpened, takeAllDelivered, panelClosed,
  cashBefore, cashAfter, depositBefore = null, depositAfter = null,
  walletBefore, walletAfter}) {
  if (panelOpened !== true) return {ok: false, status: 'biz-fail', reason: 'salary-box-not-opened'};
  if (takeAllDelivered !== true) return {ok: false, status: 'biz-fail', reason: 'salary-take-all-not-delivered'};
  if (panelClosed !== true) return {ok: false, status: 'biz-fail', reason: 'salary-box-not-closed'};
  const cashOk = Number.isSafeInteger(cashBefore ?? walletBefore) && Number.isSafeInteger(cashAfter ?? walletAfter);
  const depositOk = Number.isSafeInteger(depositBefore) && Number.isSafeInteger(depositAfter);
  if (!cashOk && !depositOk) return {ok: false, status: 'oracle-invalid', reason: 'wallet-unexposed'};
  const cashDelta = cashOk ? (cashAfter ?? walletAfter) - (cashBefore ?? walletBefore) : 0;
  const depositDelta = depositOk ? depositAfter - depositBefore : 0;
  if (cashDelta <= 0 && depositDelta <= 0) return {ok: false, status: 'biz-fail', reason: 'wallet-did-not-increase'};
  return {ok: true, status: 'verified', reason: null, delta: Math.max(cashDelta, 0) + Math.max(depositDelta, 0),
    cashDelta, depositDelta};
}

/**
 * RN-042 chest block: after a claim the duty row must stay blocked while any
 * reward remains. An emptied chest is a failed construction, not a pass.
 */
export function evaluateChestBlock({dutyBlocked, openedPanels = []} = {}) {
  if (dutyBlocked !== true) return {ok: false, status: 'data-precondition', reason: 'chest-emptied-cannot-verify-block'};
  if (openedPanels.length) return {ok: false, status: 'biz-fail', reason: `blocked-duty-opened-${openedPanels[0]}`};
  return {ok: true, status: 'verified', reason: null};
}

/**
 * RN-043 issued-kit loss is observed AFTER death and BEFORE the Death-mode
 * re-equip. Respawn re-issues the kit (`selectPreset` Death → outfit), so
 * comparing weapon slots after respawn would false-fail.
 */
export function evaluatePoliceDeathLoss({identity, alive, issuedBefore, issuedAfterDeath, downedCause}) {
  const reasons = [];
  if (identity !== 'police') reasons.push('not-on-duty-at-death');
  if (alive !== false) reasons.push('death-not-observed');
  if (downedCause && downedCause !== 'death') reasons.push('death-overlay-cause-mismatch');
  const issuedGone = (issuedBefore ?? []).length === 0
    || (issuedBefore ?? []).every(name => !(issuedAfterDeath ?? []).includes(name));
  if ((issuedBefore ?? []).length > 0 && !issuedGone) reasons.push('issued-gear-not-lost');
  return {ok: reasons.length === 0, status: reasons.length ? 'biz-fail' : 'verified', reasons};
}

/**
 * Evaluate RN-043 police respawn: identity stays police, personal bag does not
 * shrink, issued kit is re-issued by the Death-mode equip flow, and the player
 * is alive in the city.
 */
export function evaluatePoliceDeath({identityBefore, identityAfter, personalBefore, personalAfter,
  issuedBefore, issuedAfter, respawnLocId, deathLoss, aliveAfter = true}) {
  const reasons = [];
  if (identityBefore !== 'police') reasons.push('not-on-duty-before');
  if (identityAfter !== 'police') reasons.push('identity-lost-after-death');
  if (aliveAfter !== true) reasons.push('respawn-not-alive');
  const personalKept = (personalBefore ?? []).every(name => (personalAfter ?? []).includes(name));
  if (!personalKept) reasons.push('personal-gear-lost');
  if ((issuedBefore ?? []).length > 0 && (issuedAfter ?? []).length === 0) reasons.push('issued-gear-not-reissued');
  if (respawnLocId !== 'roam') reasons.push('respawn-not-in-city');
  if (deathLoss !== true) reasons.push('death-loss-not-recorded');
  return {ok: reasons.length === 0, status: reasons.length ? 'biz-fail' : 'verified', reasons};
}

/**
 * Bribe release receipt. `cuffed !== true` is not enough: a failed QA read
 * leaves `cuffed` undefined, and an AI jail after `aiJailDelaySec` (20s,
 * `police-identity-rules.json`) also clears cuffed. Product accept sets
 * `finishBribe` (`human.ts:594-605`) which opens the bribe departure overlay.
 */
export function evaluateBribeRelease({status, overlayCause} = {}) {
  if (status?.ok !== true || typeof status.player?.cuffed !== 'boolean') {
    return {ok: false, status: 'oracle-invalid', reason: 'cuffed-unexposed'};
  }
  if (status.player.cuffed === true) return {ok: false, status: 'biz-fail', reason: 'still-cuffed'};
  if (overlayCause !== 'bribe') return {ok: false, status: 'biz-fail', reason: 'bribe-departure-not-shown'};
  return {ok: true, status: 'verified', reason: null};
}

/** Deposit debit after an accepted bribe. Unreadable deposit is oracle-invalid. */
export function evaluateDepositDebit({depositBefore, depositAfter, minDebit = 1} = {}) {
  if (!Number.isSafeInteger(depositBefore) || !Number.isSafeInteger(depositAfter)) {
    return {ok: false, status: 'oracle-invalid', reason: 'deposit-unexposed'};
  }
  const debit = depositBefore - depositAfter;
  if (debit < minDebit) return {ok: false, status: 'biz-fail', reason: 'deposit-did-not-decrease', debit};
  return {ok: true, status: 'verified', reason: null, debit};
}

/** RN-042 lawful income: jail must complete and the duty dialog must show earnings. */
export function evaluateShiftIncome({jailed, earnings} = {}) {
  if (jailed !== true) return {ok: false, status: 'biz-fail', reason: 'jail-not-completed'};
  if (!Number.isSafeInteger(earnings) || earnings <= 0) {
    return {ok: false, status: 'oracle-invalid', reason: 'shift-earnings-unexposed'};
  }
  return {ok: true, status: 'verified', reason: null, earnings};
}

/** Next legal bribe step after a refuse (`BRIBE.step` = 10000). */
export function nextBribeAmount(current, {step = 10_000, max = 1_500_000} = {}) {
  const base = Number.isSafeInteger(current) && current > 0 ? current : step;
  const next = base + step;
  return next <= max ? next : null;
}

/** Pick the enabled primary city/respawn button on the downed overlay. */
export function selectDownedPrimary(overlay) {
  if (overlay?.present !== true) return null;
  return (overlay.buttons ?? []).find(btn => btn.kind === 'primary' && btn.rect && btn.disabled !== true) ?? null;
}

export {POLICE_DESK_KIND};
