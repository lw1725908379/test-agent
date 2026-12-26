import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveAndroidRunPolicy} from '../framework/runtime-policy.mjs';
import {deriveHoldBudgets} from './walk-coach.mjs';
import {heldReadBudget} from '../device/qa-motion.mjs';
const combo = (margin, seg) => {
  const env={RN_ANDROID_WALK_HOLD_TRANSPORT_MARGIN_MS:String(margin),RN_ANDROID_WALK_SEGMENT_BUDGET_MS:String(seg)};
  const p=resolveAndroidRunPolicy(env);
  return deriveHoldBudgets(heldReadBudget(p),p);
};
test('stable combo allows 2 steps with safety margin', () => {
  const b=combo(700,1800);
  assert.equal(b.readOpMs,1200);
  assert.equal(b.holdDeadlineMs,1900);
  assert.equal(b.segmentBudgetMs,1800);
  assert.equal(b.worstCaseHoldMs,2900);
  assert.equal(b.worstCaseHoldMarginMs,100);
  assert.ok(400 + b.touchOpMs + b.journalOpMs + b.readOpMs <= b.segmentBudgetMs);
  const base=combo(600,1700);
  assert.ok(400 + base.touchOpMs + base.journalOpMs + base.readOpMs > base.segmentBudgetMs);
});
