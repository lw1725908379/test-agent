/*
 * Offline unit tests for privacy-redact.mjs (visual layer, node:test). Pixels and
 * PNGs are synthesized in memory; a test-only encoder crafts otherwise rejected
 * PNG variants to exercise decoder fail-closed paths. No device frame, real
 * screenshot, model call or file I/O beyond node:test's own reporting is used.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {
  decodePng, encodePngRgba, redactFrame, verifyRedaction, sha256,
  REDACTION_VERSION, REDACTION_PRIVACY_SCOPE,
} from './privacy-redact.mjs';

// Test helper: deterministic opaque RGBA gradient so any byte change under test
// is attributable to redaction, not random input.
function makePixels(width, height) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    data[i] = (x * 7 + y * 3) & 0xff;
    data[i + 1] = (x * 11 + 9) & 0xff;
    data[i + 2] = (y * 13 + 5) & 0xff;
    data[i + 3] = 255;
  }
  return data;
}

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
// Test-local CRC matching the production table, so crafted chunks decode.
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
// Test helper: assemble one valid PNG chunk for the crafting encoder.
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crc]);
}
/*
 * Test-only encoder to exercise decoder filters and RGB color type. Deliberately
 * allows unsupported bitDepth/interlace values so decodePng's rejection paths can
 * be verified without a device; the Sub filter it writes mirrors production PNG
 * filtering. Not used to produce any real capture.
 */
function craftPng({width, height, colorType = 6, bitDepth = 8, interlace = 0, filter = 0}) {
  const rgba = makePixels(width, height);
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const stride = width * channels;
  const bytes = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < channels; c++) {
    bytes[y * stride + x * channels + c] = rgba[(y * width + x) * 4 + c];
  }
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + stride)] = filter;
    for (let x = 0; x < stride; x++) {
      const left = (filter === 1 && x >= channels) ? bytes[y * stride + x - channels] : 0;
      raw[y * (1 + stride) + 1 + x] = (bytes[y * stride + x] - left) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bitDepth; ihdr[9] = colorType; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = interlace;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Test fixture: derive orientation from dimensions, with overrides for the
// invalid/mismatched frame cases. No real device frame is represented.
const frameFor = (width, height, overrides = {}) => ({
  id: 'f1', width, height, capturedAtMs: 1000, orientation: width > height ? 'landscape' : 'portrait', ...overrides,
});

test('png codec roundtrips RGBA pixels and reports exact dimensions', () => {
  const data = makePixels(9, 7);
  const png = encodePngRgba({width: 9, height: 7, data});
  const decoded = decodePng(png);
  assert.equal(decoded.width, 9);
  assert.equal(decoded.height, 7);
  assert.deepEqual(Array.from(decoded.data), Array.from(data));
});

test('redacts overlapping declared regions in landscape and portrait and verifies bytes', () => {
  for (const [width, height] of [[32, 18], [9, 16]]) {
    const data = makePixels(width, height);
    const png = encodePngRgba({width, height, data});
    const regions = [
      {x: 0, y: 0, w: Math.min(12, width), h: 4, reason: 'account-watermark'},
      {x: Math.min(2, width - 1), y: 1, w: Math.min(6, width - 2), h: 4, reason: 'account-name'},
    ];
    const {redactedPng, receipt} = redactFrame({
      frame: frameFor(width, height), png, protectedRegions: regions,
      policyId: 'synthetic-profile-v1', redactedAtMs: 1200,
    });
    assert.equal(receipt.version, REDACTION_VERSION);
    assert.equal(receipt.privacyScope, REDACTION_PRIVACY_SCOPE);
    assert.equal(receipt.regionMaskingVerified, true);
    assert.equal(receipt.redactedSha256, sha256(redactedPng));
    assert.equal(JSON.stringify(Object.keys(receipt).sort()), JSON.stringify([
      'capturedAtMs', 'frameId', 'height', 'maskColor', 'maskedPixels', 'mergedRegions',
      'orientation', 'policyId', 'privacyScope', 'redactedAtMs', 'redactedSha256',
      'regionMaskingVerified', 'regions', 'version', 'width',
    ]));
    const decoded = decodePng(redactedPng);
    const original = decodePng(png);
    let maskedCount = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const inRegion = regions.some(r => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
      if (inRegion) {
        maskedCount++;
        assert.deepEqual(Array.from(decoded.data.subarray(i, i + 4)), [0, 0, 0, 255]);
      } else {
        assert.deepEqual(Array.from(decoded.data.subarray(i, i + 4)), Array.from(original.data.subarray(i, i + 4)));
      }
    }
    assert.equal(receipt.maskedPixels, maskedCount);
    const verified = verifyRedaction({png: redactedPng, receipt, frameId: 'f1', nowMs: 1500});
    assert.equal(verified.ok, true);
    assert.equal(verified.regionMaskingVerified, true);
    assert.equal(verified.privacyScope, REDACTION_PRIVACY_SCOPE);
    assert.equal(Object.hasOwn(verified, 'redactionVerified'), false);
  }
});

test('verification fails closed on tampering, forged masks, stale frames and bad receipts', () => {
  const width = 16, height = 10;
  const png = encodePngRgba({width, height, data: makePixels(width, height)});
  const regions = [{x: 1, y: 1, w: 5, h: 3, reason: 'notification'}];
  const {redactedPng, receipt} = redactFrame({
    frame: frameFor(width, height), png, protectedRegions: regions, policyId: 'synthetic-profile-v1', redactedAtMs: 1200,
  });
  assert.equal(verifyRedaction({png: redactedPng, receipt, frameId: 'f1', nowMs: 1500}).ok, true);

  // Re-encoded masked bytes with a matching hash still verify; altered masked pixel fails.
  const decoded = decodePng(redactedPng);
  decoded.data[(1 * width + 1) * 4] = 255;
  const tamperedPng = encodePngRgba({width, height, data: decoded.data});
  assert.equal(verifyRedaction({png: tamperedPng, receipt, frameId: 'f1'}).reason, 'hash-mismatch');
  const forgedReceipt = {...receipt, redactedSha256: sha256(tamperedPng)};
  assert.equal(verifyRedaction({png: tamperedPng, receipt: forgedReceipt, frameId: 'f1'}).reason, 'mask-not-applied');

  assert.equal(verifyRedaction({png: redactedPng, receipt, frameId: 'other'}).reason, 'frame-mismatch');
  assert.equal(verifyRedaction({png: redactedPng, receipt, frameId: 'f1', nowMs: 5000}).reason, 'stale-frame');
  assert.equal(verifyRedaction({png: redactedPng, receipt, frameId: 'f1', nowMs: 1100}).reason, 'stale-frame');
  assert.equal(verifyRedaction({png: redactedPng, receipt, frameId: 'f1', nowMs: 900}).reason, 'stale-frame');
  for (const bad of [
    null,
    {...receipt, version: 'other'},
    {...receipt, regionMaskingVerified: false},
    {...receipt, privacyScope: 'full-frame'},
    {...receipt, maskColor: [0, 0, 0, 128]},
    {...receipt, regions: [{x: 15, y: 9, w: 2, h: 2, reason: 'notification'}]},
    {...receipt, regions: []},
    {...receipt, maskedPixels: 999},
    {...receipt, redactedSha256: '0'.repeat(64)},
  ]) assert.equal(verifyRedaction({png: redactedPng, receipt: bad, frameId: 'f1'}).ok, false);
});

test('redaction rejects ambiguous frames, invalid regions and non-opaque masks', () => {
  const width = 8, height = 6;
  const data = makePixels(width, height);
  const png = encodePngRgba({width, height, data});
  const base = {frame: frameFor(width, height), png, protectedRegions: [{x: 0, y: 0, w: 2, h: 2, reason: 'status-bar'}],
    policyId: 'synthetic-profile-v1', redactedAtMs: 1200};
  assert.throws(() => redactFrame({...base, frame: frameFor(width, height, {orientation: 'portrait'})}), /orientation-mismatch/);
  assert.throws(() => redactFrame({...base, frame: {id: 'f1', width: 6, height: 6, capturedAtMs: 1000}}), /frame-orientation-ambiguous/);
  assert.throws(() => redactFrame({...base, frame: frameFor(width, height, {id: 'bad id'})}), /invalid-frame-context/);
  assert.throws(() => redactFrame({...base, protectedRegions: []}), /invalid-protected-regions/);
  assert.throws(() => redactFrame({...base, protectedRegions: [{x: 7, y: 0, w: 2, h: 2, reason: 'status-bar'}]}), /protected-region-out-of-bounds/);
  assert.throws(() => redactFrame({...base, protectedRegions: [{x: 0, y: 0, w: 2, h: 2, reason: 'secret'}]}), /invalid-protected-reason/);
  assert.throws(() => redactFrame({...base, protectedRegions: [{x: 0, y: 0, w: 2, h: 2, reason: 'status-bar', text: 'x'}]}), /invalid-protected-regions/);
  assert.throws(() => redactFrame({...base, protectedRegions: [{x: 0, y: 0, w: 1, h: 1, reason: 'status-bar'}], maskColor: [0, 0, 0, 0]}), /mask-must-be-opaque/);
  assert.throws(() => redactFrame({...base, policyId: 'bad policy'}), /invalid-policy-id/);
  assert.throws(() => redactFrame({...base, redactedAtMs: 999}), /invalid-redacted-time/);
  assert.throws(() => redactFrame({...base, frame: frameFor(width + 1, height)}), /frame-dimension-mismatch/);
});

test('png decoder accepts RGB Sub-filter and rejects unsupported or corrupt PNGs', () => {
  const width = 8, height = 6;
  const rgba = makePixels(width, height);
  const rgbPng = craftPng({width, height, colorType: 2, filter: 1});
  const decoded = decodePng(rgbPng);
  assert.equal(decoded.width, width);
  assert.equal(decoded.height, height);
  for (let p = 0; p < width * height; p++) {
    assert.equal(decoded.data[p * 4], rgba[p * 4]);
    assert.equal(decoded.data[p * 4 + 1], rgba[p * 4 + 1]);
    assert.equal(decoded.data[p * 4 + 2], rgba[p * 4 + 2]);
    assert.equal(decoded.data[p * 4 + 3], 255);
  }
  assert.throws(() => decodePng(craftPng({width, height, colorType: 6, bitDepth: 16})), /unsupported-png/);
  assert.throws(() => decodePng(craftPng({width, height, colorType: 6, interlace: 1})), /unsupported-png/);
  const good = encodePngRgba({width, height, data: rgba});
  const corrupt = Buffer.from(good);
  corrupt[20] ^= 0xff;
  assert.throws(() => decodePng(corrupt), /png-crc-mismatch/);
  assert.throws(() => decodePng(Buffer.from('not a png')), /invalid-png-signature/);
  const truncated = good.subarray(0, good.length - 4);
  assert.throws(() => decodePng(truncated), /incomplete-png|invalid-png/);
  assert.throws(() => decodePng(Buffer.concat([good, Buffer.from('trailing-secret')])), /invalid-png-trailing-data/);
});
