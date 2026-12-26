/**
 * Offline tests for device/story-log-supplement.mjs: bounded marker counting,
 * sanitized output (no raw lines/secrets), non-authoritative flag and
 * unavailable-source degradation. No device or network is contacted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {collectStoryLogSupplement, summarizeStoryLogText, STORY_LOG_MARKERS} from './story-log-supplement.mjs';

test('summarizes story markers without retaining raw log content', () => {
  assert.ok(STORY_LOG_MARKERS.length >= 5);
  const secret = 'account=super-secret-openid token=raw-token';
  const summary = summarizeStoryLogText([
    `[scene] prison_talk done`,
    `[guide] flags.kol=1 ${secret}`,
    `[talk] talk.outcome id=kol_quest`,
    `[perf] fps=60`,
  ].join('\n'));
  assert.equal(summary.lines, 4);
  assert.equal(summary.matchedMarkers.includes('prison_talk'), true);
  assert.equal(summary.matchedMarkers.includes('kol'), true);
  assert.equal(summary.matchedMarkers.includes('talk_outcome'), true);
  assert.equal(summary.matches, 3);
  assert.equal(JSON.stringify(summary).includes('super-secret-openid'), false);
  assert.equal(JSON.stringify(summary).includes('raw-token'), false);
  assert.equal(summarizeStoryLogText('').matches, 0);
});

test('supplement probes rn_boot.log and logcat, reports found markers and never satisfies oracle', async () => {
  const calls = [];
  const result = await collectStoryLogSupplement({
    packageName: 'com.example.app',
    runCommand: async (args, timeout) => {
      calls.push({args, timeout});
      if (args[0] === 'shell') return '[boot] prison_spit done\n';
      if (args[0] === 'logcat') return '[net] talk.outcome id=kol_quest\n';
      throw new Error('unexpected');
    },
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].args[0], 'shell');
  assert.equal(calls[0].args.includes('/sdcard/Android/data/com.example.app/files/rn_boot.log'), true);
  assert.equal(calls[1].args.includes('RedNameHybrid:I'), true);
  assert.equal(result.status, 'found');
  assert.deepEqual(result.matchedMarkers.sort(), ['prison_spit', 'talk_outcome']);
  assert.equal(result.satisfiesOracle, false);
  assert.equal(result.authority, 'non-authoritative-runtime-log');
  assert.equal(result.sources.length, 2);
  assert.equal(JSON.stringify(result).includes('kol_quest'), false, 'raw log content is not copied');
});

test('supplement returns not-found and unavailable states without throwing', async () => {
  const none = await collectStoryLogSupplement({
    packageName: 'com.example.app',
    runCommand: async () => 'fps=60 nothing here\n',
  });
  assert.equal(none.status, 'not-found');
  assert.deepEqual(none.matchedMarkers, []);
  assert.equal(none.satisfiesOracle, false);

  const unavailable = await collectStoryLogSupplement({
    packageName: 'com.example.app',
    runCommand: async () => { throw new Error('adb-failed'); },
  });
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.sources.every(source => source.ok === false), true);
  assert.equal(unavailable.satisfiesOracle, false);
});
