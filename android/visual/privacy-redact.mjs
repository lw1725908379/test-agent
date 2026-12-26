/*
 * Offline, fail-closed synthetic verification for visual frame redaction
 * (visual layer). This module never captures a device frame, stores raw
 * screenshots or calls a model. It proves declared sensitive regions are
 * replaced by an opaque mask in the exact PNG bytes described by a receipt.
 * It does NOT prove absence of invisible watermarks nor validate real device
 * watermark coordinates; see docs/视觉脱敏与候选证据.md. Callers own the
 * approved capture profile, frame bytes and any persistence of the masked PNG
 * or receipt; functions here only transform and verify data in memory.
 */
import {createHash} from 'node:crypto';
import {deflateSync, inflateSync} from 'node:zlib';

export const REDACTION_VERSION = 'rn-region-redaction-v1';
export const REDACTION_PRIVACY_SCOPE = 'declared-region-mask-only';
export const REGION_REASONS = Object.freeze([
  'account-watermark', 'account-name', 'notification', 'status-bar', 'debug-overlay', 'other-sensitive',
]);
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const ORIENTATIONS = new Set(['landscape', 'portrait']);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const fail = reason => { throw new Error(reason); };
const isFiniteNumber = x => typeof x === 'number' && Number.isFinite(x);
const isInt = x => typeof x === 'number' && Number.isSafeInteger(x);
const isBox = b => b && typeof b === 'object' && !Array.isArray(b) &&
  ['x', 'y', 'w', 'h'].every(k => isInt(b[k])) && b.x >= 0 && b.y >= 0 && b.w >= 1 && b.h >= 1;
// Hex SHA-256 of the exact bytes that will be sent or saved: receipt integrity
// binding, not a redaction proof on its own.
export const sha256 = value => createHash('sha256').update(value).digest('hex');

// Precomputed PNG CRC-32 polynomial table, built once at module load.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

/**
 * PNG chunk CRC-32 over type+data using the precomputed table. A mismatch fails
 * decoding rather than trusting the chunk payload.
 */
function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Build one length+type+data+CRC PNG chunk with a big-endian length. Used only
 * by the in-memory encoder; reads no image data from disk.
 */
function pngChunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const body = Buffer.concat([tag, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([head, body, crc]);
}

/**
 * PNG Paeth filter predictor for one byte: pick the nearest of left/up/up-left
 * so decodePng can reconstruct filtered scanlines losslessly.
 */
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
}

/**
 * Encode raw RGBA bytes into a minimal 8-bit, non-interlaced RGBA PNG (all rows
 * use filter None, zlib level 9). width/height are pixels and data must be exactly
 * width*height*4 bytes; each side is capped at 16384. Throws invalid-png-size /
 * invalid-rgba-data. Pure in-memory operation: no frame capture or persistence.
 */
export function encodePngRgba({width, height, data}) {
  if (!isInt(width) || !isInt(height) || width < 1 || height < 1 || width > 16384 || height > 16384)
    fail('invalid-png-size');
  if (!(data instanceof Uint8Array) || data.length !== width * height * 4) fail('invalid-rgba-data');
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 4);
    raw[row] = 0; // filter: None
    raw.set(data.subarray(y * width * 4, (y + 1) * width * 4), row + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, {level: 9})),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Decode an 8-bit non-interlaced RGB/RGBA PNG buffer into {width,height,data} RGBA.
 * Validates signature, CRC, chunk order, dimensions and color type; RGB input is
 * expanded with alpha 255. Fail-closed with reason-coded throws on corruption,
 * truncation, trailing data or unsupported variants. Handles only the supplied
 * buffer; owns no child process or file handle.
 */
export function decodePng(buffer) {
  if (!Buffer.isBuffer(buffer) && !(buffer instanceof Uint8Array)) fail('invalid-png-buffer');
  const png = Buffer.from(buffer);
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) fail('invalid-png-signature');
  let offset = 8, ihdr = null, idat = [], ended = false;
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset);
    if (length > 64 * 2 ** 20 || offset + 12 + length > png.length) fail('invalid-png-chunk');
    const type = png.toString('ascii', offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    const stored = png.readUInt32BE(offset + 8 + length);
    if (crc32(png.subarray(offset + 4, offset + 8 + length)) !== stored) fail('png-crc-mismatch');
    offset += 12 + length;
    if (!/^[A-Za-z]{4}$/.test(type)) fail('invalid-png-chunk');
    if (type === 'IHDR') {
      if (ihdr || length !== 13) fail('invalid-png-ihdr');
      ihdr = {
        width: data.readUInt32BE(0), height: data.readUInt32BE(4),
        bitDepth: data[8], colorType: data[9], compression: data[10], filter: data[11], interlace: data[12],
      };
    } else if (type === 'IDAT') {
      if (!ihdr || ended) fail('invalid-png-order');
      idat.push(data);
    } else if (type === 'IEND') {
      if (!ihdr || length !== 0) fail('invalid-png-iend');
      ended = true;
      if (offset !== png.length) fail('invalid-png-trailing-data');
      break;
    } else if (type === 'PLTE' || type === 'tRNS') {
      fail('unsupported-png');
    } else if (type.charCodeAt(0) < 97) {
      fail('unsupported-png'); // unknown critical chunk
    }
  }
  if (!ihdr || !ended || !idat.length) fail('incomplete-png');
  if (ihdr.bitDepth !== 8 || !(ihdr.colorType === 2 || ihdr.colorType === 6) ||
      ihdr.compression !== 0 || ihdr.filter !== 0 || ihdr.interlace !== 0)
    fail('unsupported-png');
  const {width, height} = ihdr;
  if (width < 1 || height < 1 || width > 16384 || height > 16384) fail('invalid-png-size');
  const channels = ihdr.colorType === 6 ? 4 : 3;
  let raw;
  try { raw = inflateSync(Buffer.concat(idat), {maxOutputLength: height * (1 + width * channels) + 1}); }
  catch { fail('invalid-png-data'); }
  if (raw.length !== height * (1 + width * channels)) fail('invalid-png-data');
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const src = y * (1 + stride);
    const kind = raw[src];
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const value = raw[src + 1 + x];
      const left = x >= channels ? pixels[dst + x - channels] : 0;
      const up = y > 0 ? pixels[dst - stride + x] : 0;
      const upLeft = (x >= channels && y > 0) ? pixels[dst - stride + x - channels] : 0;
      let out;
      if (kind === 0) out = value;
      else if (kind === 1) out = value + left;
      else if (kind === 2) out = value + up;
      else if (kind === 3) out = value + ((left + up) >> 1);
      else if (kind === 4) out = value + paeth(left, up, upLeft);
      else fail('invalid-png-filter');
      pixels[dst + x] = out & 0xff;
    }
  }
  if (channels === 4) return {width, height, data: new Uint8Array(pixels)};
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < pixels.length; i += 3, j += 4) {
    rgba[j] = pixels[i]; rgba[j + 1] = pixels[i + 1]; rgba[j + 2] = pixels[i + 2]; rgba[j + 3] = 255;
  }
  return {width, height, data: rgba};
}

/**
 * Derive landscape/portrait from pixel dimensions, or null for a square frame.
 * Used to cross-check frame metadata; callers must not treat null as a valid side.
 */
function inferOrientation(width, height) {
  if (width > height) return 'landscape';
  if (height > width) return 'portrait';
  return null;
}

/**
 * Validate and copy declared sensitive rectangles (x/y/w/h pixels, reason) into
 * a whitelisted 1..32 entry list. Rejects unknown keys/reasons, non-integer boxes
 * and out-of-bounds regions so a model or arbitrary pixel set cannot widen the
 * protected area. Throws invalid-protected-regions / protected-region-out-of-bounds
 * / invalid-protected-reason; returns fresh objects only.
 */
function normalizeRegions(regions, width, height) {
  if (!Array.isArray(regions) || regions.length === 0 || regions.length > 32) fail('invalid-protected-regions');
  const normalized = [];
  for (const region of regions) {
    if (!region || typeof region !== 'object' || Array.isArray(region)) fail('invalid-protected-regions');
    const keys = Object.keys(region);
    if (keys.some(k => !['x', 'y', 'w', 'h', 'reason'].includes(k))) fail('invalid-protected-regions');
    if (!isBox(region)) fail('invalid-protected-regions');
    if (region.x + region.w > width || region.y + region.h > height) fail('protected-region-out-of-bounds');
    if (!REGION_REASONS.includes(region.reason)) fail('invalid-protected-reason');
    normalized.push({x: region.x, y: region.y, w: region.w, h: region.h, reason: region.reason});
  }
  return normalized;
}

/**
 * Merge touching/overlapping protected rectangles into disjoint bounds so the
 * receipt can report a stable merged count. Reasons are dropped intentionally
 * (only geometry affects masking); inputs are not mutated.
 */
function mergeRegions(regions) {
  const merged = [];
  for (const region of regions) {
    let next = {x: region.x, y: region.y, w: region.w, h: region.h};
    for (let i = 0; i < merged.length;) {
      const other = merged[i];
      const touches = next.x <= other.x + other.w && other.x <= next.x + next.w &&
        next.y <= other.y + other.h && other.y <= next.y + next.h;
      if (!touches) { i++; continue; }
      const x = Math.min(next.x, other.x), y = Math.min(next.y, other.y);
      const right = Math.max(next.x + next.w, other.x + other.w);
      const bottom = Math.max(next.y + next.h, other.y + other.h);
      next = {x, y, w: right - x, h: bottom - y};
      merged.splice(i, 1);
      i = 0;
    }
    merged.push(next);
  }
  return merged;
}

/**
 * Resolve an optional mask RGBA to a copied, fully opaque color (default black).
 * Rejects non-integer/out-of-range channels and alpha<255, since a translucent
 * mask would leave sensitive pixels recoverable. Throws invalid-mask-color /
 * mask-must-be-opaque.
 */
function normalizeMask(maskColor) {
  const color = maskColor ?? [0, 0, 0, 255];
  if (!Array.isArray(color) || color.length !== 4 || color.some(v => !isInt(v) || v < 0 || v > 255))
    fail('invalid-mask-color');
  if (color[3] !== 255) fail('mask-must-be-opaque');
  return color.slice();
}

/**
 * Validate the trusted frame descriptor for redaction. Returns null when usable,
 * else a reason code; requires a SAFE_ID id, sides >=2 integer pixels, a finite
 * capturedAtMs and an orientation agreeing with dimensions when supplied.
 */
function validateFrame(frame) {
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return 'invalid-frame-context';
  if (typeof frame.id !== 'string' || !SAFE_ID.test(frame.id)) return 'invalid-frame-context';
  if (!isInt(frame.width) || !isInt(frame.height) || frame.width < 2 || frame.height < 2) return 'invalid-frame-context';
  if (!isFiniteNumber(frame.capturedAtMs)) return 'invalid-frame-context';
  const derived = inferOrientation(frame.width, frame.height);
  if (!derived) return 'frame-orientation-ambiguous';
  if (frame.orientation !== undefined && !ORIENTATIONS.has(frame.orientation)) return 'orientation-mismatch';
  if (frame.orientation !== undefined && frame.orientation !== derived) return 'orientation-mismatch';
  return null;
}

/**
 * Opaque-mask the declared regions of one PNG and return {redactedPng,receipt}.
 * Protected regions are the only allowed sensitive zones and must come from an
 * approved capture profile, never a model or arbitrary pixels; redactedAtMs must
 * be >= frame.capturedAtMs. Re-encodes and decodes the result to verify every
 * masked pixel equals the mask and every other pixel is unchanged before issuing
 * a metadata-only receipt (hash, counts, merged region count). Throws reason-coded
 * errors on invalid input or verification failure. Pure in-memory transform: the
 * caller owns the source bytes and any persistence/upload of the result.
 */
export function redactFrame({frame, png, protectedRegions, policyId, redactedAtMs, maskColor}) {
  const frameError = validateFrame(frame);
  if (frameError) fail(frameError);
  if (typeof policyId !== 'string' || !SAFE_ID.test(policyId)) fail('invalid-policy-id');
  if (!isFiniteNumber(redactedAtMs) || redactedAtMs < frame.capturedAtMs) fail('invalid-redacted-time');
  const mask = normalizeMask(maskColor);
  const regions = normalizeRegions(protectedRegions, frame.width, frame.height);
  const original = decodePng(png);
  if (original.width !== frame.width || original.height !== frame.height) fail('frame-dimension-mismatch');
  const orientation = frame.orientation ?? inferOrientation(frame.width, frame.height);
  const masked = new Uint8Array(original.data);
  for (const region of regions) {
    for (let y = region.y; y < region.y + region.h; y++) {
      for (let x = region.x; x < region.x + region.w; x++) {
        const i = (y * frame.width + x) * 4;
        masked[i] = mask[0]; masked[i + 1] = mask[1]; masked[i + 2] = mask[2]; masked[i + 3] = mask[3];
      }
    }
  }
  const redactedPng = encodePngRgba({width: frame.width, height: frame.height, data: masked});
  const check = decodePng(redactedPng);
  if (check.width !== frame.width || check.height !== frame.height) fail('redaction-verify-failed');
  const covered = new Uint8Array(frame.width * frame.height);
  for (const region of regions)
    for (let y = region.y; y < region.y + region.h; y++)
      for (let x = region.x; x < region.x + region.w; x++) covered[y * frame.width + x] = 1;
  let maskedPixels = 0;
  for (let p = 0; p < covered.length; p++) {
    if (covered[p]) {
      maskedPixels++;
      const i = p * 4;
      if (check.data[i] !== mask[0] || check.data[i + 1] !== mask[1] ||
          check.data[i + 2] !== mask[2] || check.data[i + 3] !== mask[3]) fail('redaction-verify-failed');
    } else {
      const i = p * 4;
      if (check.data[i] !== original.data[i] || check.data[i + 1] !== original.data[i + 1] ||
          check.data[i + 2] !== original.data[i + 2] || check.data[i + 3] !== original.data[i + 3])
        fail('redaction-verify-failed');
    }
  }
  const merged = mergeRegions(regions);
  const receipt = {
    version: REDACTION_VERSION,
    frameId: frame.id,
    capturedAtMs: frame.capturedAtMs,
    redactedAtMs,
    width: frame.width,
    height: frame.height,
    orientation,
    policyId,
    maskColor: mask,
    maskedPixels,
    mergedRegions: merged.length,
    regions: regions.map(({x, y, w, h, reason}) => ({x, y, w, h, reason})),
    redactedSha256: sha256(redactedPng),
    regionMaskingVerified: true,
    privacyScope: REDACTION_PRIVACY_SCOPE,
  };
  return {redactedPng, receipt};
}

const invalidReceipt = () => ({ok: false, reason: 'invalid-receipt'});

/**
 * Re-check a receipt against the exact PNG bytes that would be sent or saved.
 * Verifies hash, frame/dimension/orientation, mask color, region coverage/count
 * and freshness (nowMs within maxAgeMs 1..10000, default 3000, of capture).
 * Returns {ok:true,...} or {ok:false,reason} and does not throw on bad receipts.
 * Deliberately does NOT return redactionVerified=true: region masking is not
 * proof that invisible watermarks or unspecified sensitive regions are safe.
 */
export function verifyRedaction({png, receipt, frameId, nowMs, maxAgeMs = 3000}) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return invalidReceipt();
  if (receipt.version !== REDACTION_VERSION || receipt.regionMaskingVerified !== true ||
      receipt.privacyScope !== REDACTION_PRIVACY_SCOPE) return invalidReceipt();
  if (typeof receipt.frameId !== 'string' || !SAFE_ID.test(receipt.frameId)) return invalidReceipt();
  if (typeof receipt.policyId !== 'string' || !SAFE_ID.test(receipt.policyId)) return invalidReceipt();
  if (!isInt(receipt.width) || !isInt(receipt.height) || receipt.width < 2 || receipt.height < 2)
    return invalidReceipt();
  if (!ORIENTATIONS.has(receipt.orientation)) return invalidReceipt();
  if (!isFiniteNumber(receipt.capturedAtMs) || !isFiniteNumber(receipt.redactedAtMs) ||
      receipt.redactedAtMs < receipt.capturedAtMs) return invalidReceipt();
  if (!isInt(receipt.maskedPixels) || receipt.maskedPixels < 1) return invalidReceipt();
  if (typeof receipt.redactedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(receipt.redactedSha256))
    return invalidReceipt();
  let mask;
  try { mask = normalizeMask(receipt.maskColor); } catch { return invalidReceipt(); }
  let regions;
  try { regions = normalizeRegions(receipt.regions, receipt.width, receipt.height); } catch { return invalidReceipt(); }
  if (!png || sha256(png) !== receipt.redactedSha256) return {ok: false, reason: 'hash-mismatch'};
  if (frameId !== undefined && frameId !== receipt.frameId) return {ok: false, reason: 'frame-mismatch'};
  if (frameId !== undefined && (typeof frameId !== 'string' || !SAFE_ID.test(frameId))) return invalidReceipt();
  let decoded;
  try { decoded = decodePng(png); } catch { return {ok: false, reason: 'invalid-png'}; }
  if (decoded.width !== receipt.width || decoded.height !== receipt.height) return {ok: false, reason: 'frame-dimension-mismatch'};
  const derived = inferOrientation(decoded.width, decoded.height);
  if (derived !== receipt.orientation) return {ok: false, reason: 'orientation-mismatch'};
  const covered = new Uint8Array(receipt.width * receipt.height);
  for (const region of regions)
    for (let y = region.y; y < region.y + region.h; y++)
      for (let x = region.x; x < region.x + region.w; x++) covered[y * receipt.width + x] = 1;
  let counted = 0;
  for (let p = 0; p < covered.length; p++) {
    if (!covered[p]) continue;
    counted++;
    const i = p * 4;
    if (decoded.data[i] !== mask[0] || decoded.data[i + 1] !== mask[1] ||
        decoded.data[i + 2] !== mask[2] || decoded.data[i + 3] !== mask[3]) return {ok: false, reason: 'mask-not-applied'};
  }
  if (counted !== receipt.maskedPixels) return {ok: false, reason: 'mask-count-mismatch'};
  if (nowMs !== undefined) {
    if (!isInt(maxAgeMs) || maxAgeMs < 1 || maxAgeMs > 10000) return {ok: false, reason: 'invalid-policy'};
    if (!isFiniteNumber(nowMs) || nowMs < receipt.capturedAtMs || nowMs < receipt.redactedAtMs ||
        nowMs - receipt.capturedAtMs > maxAgeMs) return {ok: false, reason: 'stale-frame'};
  }
  return {
    ok: true, frameId: receipt.frameId, width: receipt.width, height: receipt.height,
    orientation: receipt.orientation, redactedSha256: receipt.redactedSha256,
    maskedPixels: counted, policyId: receipt.policyId,
    regionMaskingVerified: true, privacyScope: REDACTION_PRIVACY_SCOPE,
  };
}

/**
 * Fail-closed equality check for two redacted PNG buffers via Buffer.equals.
 * Returns true only for identical bytes and throws redacted-bytes-mismatch
 * otherwise; use it to prove the bytes verified are the bytes persisted/sent.
 */
export function requireSameRedactedBytes(a, b) {
  if (!Buffer.isBuffer(a) || !Buffer.isBuffer(b) || !a.equals(b)) fail('redacted-bytes-mismatch');
  return true;
}
