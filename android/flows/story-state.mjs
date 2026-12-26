/**
 * Read-only prison/story state oracle adapted from test/flows/prologue.mjs.
 * Layer: flows, consumed by Android specs/tests; owns no device or session.
 * I/O: reads window.__game through the caller's page.evaluate and never writes
 * game state. Missing data or a disconnected backend fails closed with
 * `oracle-invalid` rather than being reported as a zeroed prison start.
 */
// Read-only adaptation of test/flows/prologue.mjs. Missing data is never zero.
/**
 * Read the live story snapshot from `page` and validate it before returning.
 * Returns normalized {locId, downstream, guideDone, kol, spit, escaped}, or
 * throws `oracle-invalid` when any field is missing or malformed.
 */
export async function readStoryState(page) {
  const raw = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const guide = g?.profile?.sys?.guide;
    const stats = g?.p?.stats ?? g?.profile?.stats;
    return {
      locId: g?.loc?.def?.id ?? null,
      downstream: Boolean(window.__game?.link?.downstream),
      guideDone: Array.isArray(guide?.done) ? guide.done : null,
      kol: guide?.flags?.kol ?? null,
      spit: stats?.prison_spit ?? null,
      escaped: stats?.prison_escaped ?? null,
    };
  });
  return validateStoryState(raw);
}

/**
 * Fail-closed shape check shared by the readers and every predicate here.
 * Accepts only a complete live snapshot: string locId, strict `downstream`,
 * string[] guideDone, and non-negative safe-integer kol/spit/escaped counters.
 * Returns the same object or throws `oracle-invalid`; never fills in zeroes.
 */
export function validateStoryState(s) {
  if (!s || typeof s.locId !== 'string' || !s.locId || s.downstream !== true ||
      !Array.isArray(s.guideDone) || !s.guideDone.every(x => typeof x === 'string') ||
      ![s.kol, s.spit, s.escaped].every(n => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error('oracle-invalid: live story state is incomplete');
  }
  return s;
}

/**
 * Identify the untouched prison start: prison location, all three counters at
 * zero, and no completed `prison_escape` guide entry. Routes through
 * validateStoryState, so an incomplete snapshot throws instead of passing as
 * a start state.
 */
export function isPrisonStart(s) {
  validateStoryState(s);
  return s.locId === 'prison' && s.kol === 0 && s.spit === 0 && s.escaped === 0 &&
    !s.guideDone.includes('prison_escape');
}

// Reuse the PC predicates once a supported reader supplies same-run, bound
// samples. These predicates validate values, not their provenance or input.
/**
 * Validate one prison progression step from validated `before`/`after` states.
 * `step` selects the entry-stage predicate and the hard assertions (A3/A5/A6/
 * A7/A9); an unknown step throws. Returns {atRequiredStage, hard, satisfied}:
 * `satisfied` also requires the expected end location and every hard check.
 * Pure value comparison only; it cannot prove same-run sample provenance.
 */
export function checkPrisonTransition(step, before, after) {
  validateStoryState(before);
  validateStoryState(after);
  let atRequiredStage, hard;
  switch(step) {
    case 'talk':
      atRequiredStage=isPrisonStart(before);
      hard={kolAtLeastOne:after.kol>=1};
      break;
    case 'tray-hold':
      atRequiredStage=before.locId==='prison' && before.escaped===0 && before.kol>=1;
      hard={A3:after.spit>before.spit};
      break;
    case 'reply':
      atRequiredStage=before.locId==='prison' && before.escaped===0 && before.kol===1 && before.spit>0;
      hard={A9:after.kol>=2};
      break;
    case 'boat-and-motel':
      atRequiredStage=before.locId==='prison' && before.kol>=2 && before.escaped===0 &&
        !before.guideDone.includes('prison_escape');
      hard={A5:after.escaped>0,A6:after.locId==='motel',A7:after.guideDone.includes('prison_escape')};
      break;
    default: throw new Error('unknown prison transition');
  }
  const expectedLocation=step==='boat-and-motel'?'motel':'prison';
  return {atRequiredStage, hard, satisfied:atRequiredStage && after.locId===expectedLocation &&
    Object.values(hard).every(Boolean)};
}

/**
 * Report the two prison guide milestones: A1 (`prison_talk`) and A4
 * (`prison_spit`) from a validated state. Throws `oracle-invalid` on an
 * incomplete snapshot; no read, write or retained state of its own.
 */
export function checkPrisonGuide(state) {
  const {guideDone}=validateStoryState(state);
  return {A1:guideDone.includes('prison_talk'),A4:guideDone.includes('prison_spit')};
}
