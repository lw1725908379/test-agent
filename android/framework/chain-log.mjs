/**
 * Android 门户 run.log 的业务 [chain] 行（对齐 PC ROW spec）。
 *
 * 业内做法：行首 ISO 时间、分层标签、动作/接口/GM/状态/判定、关键字段、禁止凭据。
 * runner `lineStamp` 见行首已有 ISO 则不再补前缀。只写 stdout，不改断言、不落 token。
 */
import {sanitizeReasonText} from './error-evidence.mjs';

/** 门户可读分层；与 PC `[chain]` 同形，便于详情页运行日志归因。 */
export const CHAIN_LAYER = Object.freeze({
  step: '步骤',
  state: '状态',
  gm: 'GM',
  api: '接口',
  assert: '判定',
  shot: '截图',
  act: '动作',
});

/** 高频输入不进 run.log，仍可写 events.jsonl。 */
export const CHAIN_NOISY_EVENTS = Object.freeze(new Set([
  'walk-stick', 'walk-stick-release', 'tap-control', 'press-interact', 'release-interact',
]));

const EVENT_LAYER = Object.freeze({
  'city-qa-wait': 'state',
  'pending-clear': 'state',
  'detention-sample': 'state',
  'detention-wait': 'state',
  'scene-load-gate': 'state',
  'god-guard-begin': 'gm',
  'god-guard-restore': 'gm',
  'gm-weapon-grant': 'gm',
  'gm-weapon-remove': 'gm',
  'gm-sim': 'gm',
  'city-combat-quiet': 'gm',
  'city-combat-quiet-restore': 'gm',
  'admin-evict-session': 'gm',
  'open-area-tp-request': 'gm',
  'resource-tp-request': 'gm',
  'resource-query': 'api',
  'resource-stand-live': 'api',
  'overlay-act': 'api',
  'overlay-open-panel': 'api',
  'city-session-sign-out': 'api',
  'city-session-renew': 'api',
  'motel-shell-entry': 'api',
  'resource-face': 'assert',
  'resource-interaction': 'assert',
  'interact-channel': 'act',
  'hold-interact': 'act',
  'hold-control': 'act',
  'city-exit-hold-attempt': 'act',
  'dismiss-panel': 'act',
  'tap-interact': 'act',
  'tap-interact-command': 'act',
});

const SKIP_KEYS = new Set(['at', 'event', 'drift', 'rejectedStand', 'target', 'liveStand', 'plan', 'landing', 'face']);

/**
 * 把任意值收成可进 run.log 的短标量；对象只抽常用诊断键。
 * @param {*} value
 * @returns {string|number|boolean|null}
 */
export function compactChainValue(value) {
  if (value == null) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? Number(Number(value.toFixed(2))) : null;
  if (typeof value === 'string') return sanitizeReasonText(value).slice(0, 160);
  if (Array.isArray(value)) return value.length;
  if (typeof value === 'object') {
    const x = Number.isFinite(value.x) ? Number(Number(value.x.toFixed(2))) : null;
    const z = Number.isFinite(value.z) ? Number(Number(value.z.toFixed(2))) : null;
    const y = Number.isFinite(value.y) ? Number(Number(value.y.toFixed(2))) : null;
    if (x != null || z != null) {
      const parts = [];
      if (x != null) parts.push(`x=${x}`);
      if (y != null) parts.push(`y=${y}`);
      if (z != null) parts.push(`z=${z}`);
      if (Number.isFinite(value.ring)) parts.push(`ring=${value.ring}`);
      return parts.join(',');
    }
    if (typeof value.id === 'string') return sanitizeReasonText(value.id);
    if (typeof value.reason === 'string') return sanitizeReasonText(value.reason);
    if (value.ok === true || value.ok === false) return value.ok;
  }
  return null;
}

/**
 * 扁平化事件字段为 k=v 列表，跳过噪声与凭据键。
 * @param {Object} event
 * @param {{max?:number}} [opts]
 * @returns {string[]}
 */
export function compactChainFields(event, {max = 10} = {}) {
  if (!event || typeof event !== 'object') return [];
  const out = [];
  const push = (key, raw) => {
    if (out.length >= max) return;
    if (SKIP_KEYS.has(key) || /openid|token|password|cookie|secret|serial|authorization/i.test(key)) return;
    const value = compactChainValue(raw);
    if (value == null || value === '') return;
    out.push(`${key}=${value}`);
  };
  for (const [key, raw] of Object.entries(event)) push(key, raw);
  const nested = event.tpCheck && typeof event.tpCheck === 'object' ? event.tpCheck : null;
  if (nested) {
    push('dist2d', nested.dist2d);
    push('canInteract', nested.canInteract);
    push('blockReason', nested.blockReason);
  }
  const point = event.point && typeof event.point === 'object' ? event.point : null;
  if (point) push('point', point);
  return out;
}

/**
 * 从 QA `/__qa/status` 投影抽一行状态，不含凭据。
 * @param {Object|null} status
 */
export function compactQaStatus(status) {
  if (!status || typeof status !== 'object') return {qa: 'unavailable'};
  const player = status.player && typeof status.player === 'object' ? status.player : {};
  const scene = status.scene && typeof status.scene === 'object' ? status.scene : {};
  const conn = status.connection && typeof status.connection === 'object' ? status.connection : {};
  const host = status.host && typeof status.host === 'object' ? status.host : {};
  return {
    loc: typeof scene.locId === 'string' ? scene.locId : null,
    scene: typeof conn.realmScene === 'string' ? conn.realmScene : null,
    identity: typeof player.identity === 'string' ? player.identity : null,
    alive: player.alive === true,
    x: compactChainValue(player.x),
    z: compactChainValue(player.z),
    loadingHidden: host.loadingHidden === true,
    routeReady: conn.routeReady === true,
  };
}

/**
 * 拼一行门户日志。调用方负责 console.log。
 * @param {{layer?:string, message:string, fields?:Object|string[]}} args
 */
export function formatChainLine({layer = 'act', message, fields} = {}) {
  const tag = CHAIN_LAYER[layer] || CHAIN_LAYER.act;
  const text = sanitizeReasonText(message || '').slice(0, 200) || 'event';
  const parts = Array.isArray(fields)
    ? fields
    : compactChainFields(fields && typeof fields === 'object' ? fields : {});
  const extra = parts.length ? ` ${parts.join(' ')}` : '';
  return `${new Date().toISOString()} [chain] [${tag}] ${text}${extra}`;
}

/**
 * 写 stdout，供 Android runner 收入 run.log。
 * @param {{layer?:string, message:string, fields?:Object|string[], write?:Function}} args
 */
export function logChain(args = {}) {
  const write = typeof args.write === 'function' ? args.write : (line) => console.log(line);
  write(formatChainLine(args));
}

/**
 * 把 runtime recordEvent 镜像成 [chain] 行；噪声事件跳过。
 * @param {Object} event
 * @param {{write?:Function}} [opts]
 * @returns {boolean} 是否写了 run.log
 */
export function logChainFromEvent(event, {write} = {}) {
  const name = typeof event?.event === 'string' ? event.event : '';
  if (!name || CHAIN_NOISY_EVENTS.has(name)) return false;
  logChain({
    layer: EVENT_LAYER[name] || 'act',
    message: name,
    fields: event,
    write,
  });
  return true;
}
