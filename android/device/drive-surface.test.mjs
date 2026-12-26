/** Offline tests for device/drive-surface.mjs: bounded CDP surface projection and semantic control selection. Pure mocks only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {DRIVE_SURFACE_EXPRESSION, projectDriveSurface, selectDriveControls} from './drive-surface.mjs';

const raw = (over = {}) => ({ok: true,
  viewport: {cssW: 792, cssH: 360, dpr: 3},
  controls: [
    {slot: 'steerL', label: '左转', boxCss: {x: 100, y: 200, w: 60, h: 60}},
    {slot: 'steerR', label: '右转', boxCss: {x: 700, y: 200, w: 60, h: 60}},
    {slot: 'throttle', label: '油门', boxCss: {x: 640, y: 280, w: 70, h: 70}},
    {slot: 'brake', label: '刹车/倒车', boxCss: {x: 640, y: 180, w: 70, h: 70}},
  ], ...over});

test('expression is read-only and bounded', () => {
  assert.ok(DRIVE_SURFACE_EXPRESSION.includes('const MAX = 32'));
  assert.equal(/dispatch|click|tap\(|injectInput|Input\.dispatch/.test(DRIVE_SURFACE_EXPRESSION), false);
});

test('rects are projected to device pixels and selected by semantic slot', () => {
  const surface = projectDriveSurface(raw());
  assert.equal(surface.ok, true);
  assert.equal(surface.viewport.widthPx, 2376);
  assert.equal(surface.controls[0].rect.devCx, 390);
  const c = selectDriveControls(surface);
  assert.equal(c.ok, true);
  assert.equal(c.steerLeft.slot, 'steerL');
  assert.equal(c.throttle.rect.devCx > 0, true);
  assert.equal(c.brake.rect.devCx > 0, true);
  assert.equal(projectDriveSurface(null), null);
  assert.equal(projectDriveSurface({ok: false}), null);
  assert.equal(projectDriveSurface({...raw(), viewport: {cssW: 0, cssH: 0, dpr: 0}}), null);
  assert.equal(selectDriveControls(projectDriveSurface({...raw(), controls: []})).reason,
    'oracle-invalid: drive-controls-unexposed');
});
