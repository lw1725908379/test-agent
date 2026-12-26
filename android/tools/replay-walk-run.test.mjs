import test from 'node:test';
import assert from 'node:assert/strict';
import { replayWalkEvents, projectPoint, parseWalkEvents } from './replay-walk-run.mjs';

const at = ms => new Date(1700000000000 + ms).toISOString();
const sample = (seq, x, z, speed = 0, cameraYaw = 90) => ({ seq, t: 1000 + seq * 100, x, y: 8.4, z, speed, cameraYaw, input: { right: 0, forward: 0 } });

test('projectPoint returns along-route arc length and lateral distance', () => {
  const route = [[0, 8.4, 0], [10, 8.4, 0], [10, 8.4, 10]];
  assert.deepEqual(projectPoint(3, 0, route), { d: 0, s: 3, total: 20 });
  const off = projectPoint(3, 2, route);
  assert.equal(off.d, 2);
  assert.equal(off.s, 3);
});

test('replayWalkEvents reconstructs segment timing, stop shift and control variants', () => {
  const events = [
    { at: at(0), event: 'route', points: [[0, 8.4, 0], [10, 8.4, 0]] },
    { at: at(100), event: 'stick-requested', sample: sample(1, 0, 0), command: { right: 0, forward: 0.35 } },
    { at: at(1500), event: 'motion-observed', sample: sample(2, 1, 0, 1.2), inputAligned: true,
      sampleDeltaMs: 1400, ackElapsedMs: 1400 },
    { at: at(1502), event: 'hold-closed', elapsedMs: 1400, upWriteVerified: true, holdReason: 'release-requested' },
    { at: at(3000), event: 'segment-neutral', sample: sample(3, 1.6, 0.2) },
    { at: at(4500), event: 'segment-neutral', sample: sample(4, 1.6, 0.2) },
    { at: at(4502), event: 'segment-continued', reason: 'budget-command', progress: 1 },
  ];
  const parsed = parseWalkEvents(events.map(event => JSON.stringify(event)).join('\n'));
  const result = replayWalkEvents(parsed);
  assert.equal(result.segments.length, 1);
  const row = result.segments[0];
  assert.equal(row.sampleToNeutralM, 0.632);
  assert.equal(row.neutralDrift, 0);
  assert.equal(row.timing.wallCmdToObsMs, 1400);
  assert.equal(row.timing.wallUpToNeutral1Ms, 1498);
  assert.equal(typeof row.replay.currentD, 'number');
  assert.equal(typeof result.aggregate.longLookaheadD.max, 'number');
  assert.equal(result.replans.length, 0);
});
