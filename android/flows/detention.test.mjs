import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDetentionCountdown, evaluateDetentionHud, evaluateDetentionProduct,
  isDetentionReject, waitDetentionRelease,
} from './detention.mjs';

test('parseDetentionCountdown reads mm:ss remaining', () => {
  assert.equal(parseDetentionCountdown('1:30'), 90);
  assert.equal(parseDetentionCountdown('0:09'), 9);
  assert.equal(parseDetentionCountdown('held'), null);
});

test('evaluateDetentionHud treats visible held countdown as held', () => {
  const held = evaluateDetentionHud({detentionNotice: {visible: true, phase: 'held', remainingText: '1:10'}});
  assert.equal(held.held, true);
  assert.equal(held.seconds, 70);
  assert.equal(evaluateDetentionHud({detentionNotice: {visible: false, phase: null, remainingText: ''}}).held, false);
});

test('evaluateDetentionProduct uses releaseIn only', () => {
  assert.equal(evaluateDetentionProduct({ok: true, state: {detention: {points: 20, releaseIn: 12}}}).held, true);
  assert.equal(evaluateDetentionProduct({ok: true, state: {detention: {points: 4, releaseIn: 0}}}).held, false);
  assert.equal(evaluateDetentionProduct({ok: false, reason: 'product-state-unavailable'}).held, false);
});

test('isDetentionReject keys off product text not wallet.action_rejected', () => {
  assert.equal(isDetentionReject({ok: false, reason: 'wallet.action_rejected', message: '临时拘留中'}), true);
  assert.equal(isDetentionReject({ok: false, reason: 'wallet.action_rejected', message: '那里附近没有能站人的地方'}), false);
});

test('waitDetentionRelease fails closed when remaining seconds do not decay', async () => {
  const out = await waitDetentionRelease({
    readHud: async () => ({detentionNotice: {visible: true, phase: 'held', remainingText: '1:30'}}),
    readProduct: async () => ({ok: true, state: {detention: {points: 20, releaseIn: 90}}}),
    sleep: async () => {},
    timeoutMs: 5000, pollMs: 1,
  });
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'detention-tick-stalled');
  assert.equal(out.held, true);
});

test('waitDetentionRelease returns once HUD is no longer held', async () => {
  let n = 0;
  const out = await waitDetentionRelease({
    readHud: async () => {
      n += 1;
      return {detentionNotice: {visible: n < 2, phase: n < 2 ? 'held' : null, remainingText: n < 2 ? '0:02' : ''}};
    },
    sleep: async () => {},
    timeoutMs: 5000, pollMs: 1,
  });
  assert.equal(out.ok, true);
  assert.equal(out.held, false);
  assert.ok(out.samples.length >= 2);
});
