/**
 * Offline tests for chain-log: ISO [chain] 行、分层标签、脱敏、噪声过滤。
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  compactChainFields, compactQaStatus, formatChainLine, logChainFromEvent, CHAIN_LAYER,
} from './chain-log.mjs';

test('formatChainLine puts ISO first and uses Chinese layer tags', () => {
  const line = formatChainLine({layer: 'step', message: '开始 S1 city-entry', fields: {loc: 'roam'}});
  assert.match(line, /^\d{4}-\d{2}-\d{2}T.*Z \[chain\] \[步骤\] 开始 S1 city-entry loc=roam$/);
  assert.equal(CHAIN_LAYER.gm, 'GM');
});

test('compactChainFields skips credentials and flattens teleport points', () => {
  const fields = compactChainFields({
    event: 'gm-sim', at: 'x',
    openid: 'secret-openid', token: 'abc',
    ok: true, command: 'TELEPORT',
    point: {x: 22.04, y: 1.25, z: 772.5},
  });
  const text = fields.join(' ');
  assert.ok(text.includes('ok=true'));
  assert.ok(text.includes('point=x=22.04,y=1.25,z=772.5'));
  assert.equal(text.includes('openid'), false);
  assert.equal(text.includes('token'), false);
  assert.equal(text.includes('event='), false);
});

test('compactQaStatus projects loc identity alive without dumping the payload', () => {
  const out = compactQaStatus({
    ok: true,
    scene: {locId: 'roam'},
    connection: {realmScene: 'city', routeReady: true},
    player: {identity: 'criminal', alive: true, x: 64.111, z: 750.25},
    host: {loadingHidden: true},
  });
  assert.deepEqual(out, {
    loc: 'roam', scene: 'city', identity: 'criminal', alive: true,
    x: 64.11, z: 750.25, loadingHidden: true, routeReady: true,
  });
  assert.equal(compactQaStatus(null).qa, 'unavailable');
});

test('logChainFromEvent skips noisy stick/tap events and writes GM', () => {
  const lines = [];
  assert.equal(logChainFromEvent({event: 'walk-stick', right: 1}, {write: (l) => lines.push(l)}), false);
  assert.equal(lines.length, 0);
  assert.equal(logChainFromEvent({event: 'god-guard-begin', ok: true, action: 'heal.god-ack'}, {write: (l) => lines.push(l)}), true);
  assert.match(lines[0], /\[chain\] \[GM\] god-guard-begin ok=true action=heal.god-ack/);
});
