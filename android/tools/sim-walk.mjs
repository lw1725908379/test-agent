/**
 * Offline, deterministic walk-control simulator for Android route candidates.
 *
 * 用途：在纯 XZ 平面上按 walk-coach 的“当前前视”与“候选长前视/短步”策略做
 * 逐段连续仿真，比较不同采样延迟与单段行程上限下的横向偏离、过冲与到达性。
 * 只做运动学近似，不访问设备、账号、forward、QA 或网络；结果不能冒充真机
 * 安全、碰撞或触控验证。
 *
 * 动力学假设（明确记录，非真机事实）：
 * - 每段内速度恒定取 targetSpeed，忽略加速/刹车、转向惯性与碰撞；
 * - 角色瞬时跟随指令方向，忽略原地转向耗时与舵效；
 * - 采样延迟被建模为“指令后延迟 observed 的墙钟/等价时长”，期间位置持续按
 *   该段命令直线推进；不含 UP 后惯性，运动样本早于 UP 的观测无法归因；
 * - 每段结束后速度归零，下一次控制以停稳状态重新计算前视。
 *
 * 结论边界：`failClosed=false` 是理想化上界，允许轨迹越过路径阈值后继续，
 * 只能比较假设控制策略；`failClosed=true` 也只是“观测时刻停止”的理想化仿真，
 * 不是生产口径：真实 reader 只能等 QA 样本回来，不能逐 dt 检测或停止。
 * `segmentTravelCapM` 的提前结束假设存在“可及时 UP”的理想控制能力，当前慢
 * reader/触控链路尚未证明可实现，不能直接据此推出真实策略。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWalkGeometry } from '../flows/walk-geometry.mjs';

const wrap = value => ((value + 180) % 360 + 360) % 360 - 180;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

// 与 android/flows/walk-geometry.mjs 一致的有界进度窗口与离线判离线。
const PROGRESS_WINDOW_BACK_M = 1.5;
const PROGRESS_WINDOW_FWD_M = 6;
const OFF_PATH_LIMIT_M = 3;

/** 将 XZ 点投影到 [x,z] 折线，返回最近横向距离、弧长与总长。 */
export function projectXz(x, z, points) {
  let best = { d: Infinity, s: 0 };
  let acc = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1];
    const [bx, bz] = points[i];
    const dx = bx - ax, dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (!len) continue;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (len * len)));
    const cx = ax + t * dx, cz = az + t * dz;
    const d = Math.hypot(x - cx, z - cz);
    if (d < best.d) best = { d, s: acc + t * len };
    acc += len;
  }
  return { ...best, total: acc };
}

/**
 * 有界进度窗口投影：只允许在 `[lastS-1.5, lastS+6]` 弧长范围内寻找最近点，
 * 与生产 `createWalkGeometry` 的投影窗口一致，避免折返路线被全局最近支路误判。
 * 窗口内无候选或横向距离超过 3m 时返回 `d:Infinity`，调用方必须 fail-closed。
 */
export function projectXzWindowed(x, z, points, lastS = 0) {
  let total = 0;
  const segments = [];
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1];
    const [bx, bz] = points[i];
    const dx = bx - ax, dz = bz - az;
    const len = Math.hypot(dx, dz);
    if (!len) continue;
    segments.push({ ax, az, dx, dz, len, start: total });
    total += len;
  }
  if (!Number.isFinite(lastS) || lastS < 0 || lastS > total) throw new RangeError('sim lastS out of route range');
  const lo = Math.max(0, lastS - PROGRESS_WINDOW_BACK_M);
  const hi = Math.min(total, lastS + PROGRESS_WINDOW_FWD_M);
  let best = { d: Infinity, s: lastS };
  for (const g of segments) {
    if (g.start > hi) break;
    if (g.start + g.len < lo) continue;
    const t = clamp(((x - g.ax) * g.dx + (z - g.az) * g.dz) / g.len ** 2,
      Math.max(0, (lo - g.start) / g.len), Math.min(1, (hi - g.start) / g.len));
    const cx = g.ax + t * g.dx, cz = g.az + t * g.dz;
    const d = Math.hypot(x - cx, z - cz);
    if (d < best.d) best = { d, s: g.start + t * g.len };
  }
  if (best.d > OFF_PATH_LIMIT_M) best = { d: Infinity, s: lastS };
  return { ...best, total };
}

/** 返回折线上距起点弧长 s 处的 [x,z] 点，s 越界时收拢到端点。 */
export function pointAtRoute(points, s) {
  let acc = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1];
    const [bx, bz] = points[i];
    const len = Math.hypot(bx - ax, bz - az);
    if (!len) continue;
    if (s <= acc + len) {
      const t = Math.max(0, Math.min(1, (s - acc) / len));
      return [ax + (bx - ax) * t, az + (bz - az) * t];
    }
    acc += len;
  }
  return points.at(-1);
}

/** 把产品触控命令的 right/forward 单位向量转为世界 XZ 单位位移。
 * 产品约定 cameraYaw=0 时 right>0 映射 -X、forward>0 映射 +Z。 */
export function toWorldUnit(right, forward, cameraYaw) {
  const offset = Math.atan2(-right, forward) * 180 / Math.PI;
  const rad = (cameraYaw + offset) * Math.PI / 180;
  return { dx: Math.sin(rad), dz: Math.cos(rad) };
}

/**
 * 对给定状态计算控制建议。当前策略复用 walk-geometry 的前视/速度剖面；候选
 * longLookahead 仅改变前视点，不改变 targetSpeed。返回 null 表示已脱离路径。
 */
export function controlStep(geometry, route, state, lastS, variant) {
  const advice = geometry(
    { x: state.x, z: state.z, speed: state.speed, cameraYaw: state.cameraYaw },
    lastS,
  );
  if (!advice.ok) return null;
  let lookahead = advice.lookahead;
  let direction = advice.direction;
  if (variant === 'longLookahead') {
    lookahead = Math.min(4, Math.max(advice.lookahead, advice.targetSpeed * 1.5));
    const [tx, tz] = pointAtRoute(route, advice.s + lookahead);
    const worldAim = Math.atan2(tx - state.x, tz - state.z) * 180 / Math.PI;
    const offset = wrap(worldAim - state.cameraYaw) * Math.PI / 180;
    direction = { right: Math.sin(offset), forward: Math.cos(offset) };
  }
  // walk-coach 会取 `right:-direction.right` 后再发送触控；这里等价转换。
  return { ...advice, lookahead, direction, world: toWorldUnit(-direction.right, direction.forward, state.cameraYaw) };
}

/** 构造一致的空仿真失败结果，避免在参数校验后继续推进。 */
function failSim(reason) {
  return {
    status: 'failed',
    route: null,
    start: null,
    cameraYaw: null,
    variant: null,
    failClosed: null,
    sampleDelayMs: null,
    segmentTravelCapM: null,
    segments: [],
    failures: [{ reason }],
    aggregate: null,
    assumptionLevel: 'invalid',
    dynamicsAssumptions: [],
  };
}

/**
 * 连续仿真一条 walk 路线。`route` 为 [x,z] 折线；`variant` 支持 current、
 * longLookahead；`sampleDelayMs` 是每段“命令到下一次观测”的等价延迟；
 * `segmentTravelCapM` 限制每段推进距离；每步按 dtMs 更新模拟位置。
 *
 * `segmentTravelCapM` 是理想化控制能力上界：它通过提前结束 `duration` 实现，
 * 隐式假设控制器能在到达行程上限时立即可靠地发出 UP。当前慢 reader/触控链路
 * 尚未证明具备这种及时 UP 能力，因此该参数不能直接推导为真实策略。
 *
 * `failClosed=true` 只在每个观测时刻（段末）判断停止：若观测位置横向距离超过
 * `overThresholdM`，立即结束且不会在同一次运行中标记 `arrived`。这不是生产
 * 口径，仍假设位置/采样/位移模型理想、无碰撞且每段能按模型推进；途中真实
 * 偏离另以 `trajectoryMaxDev` 全知指标单独记录，不用于停止判定。
 * `failClosed=false` 仅用于比较假设轨迹的偏离上界，输出 `status` 仍可能是
 * `arrived`，不得当生产结论。
 *
 * 返回段级记录、横向偏离聚合、失败事件与明确的动力学假设。
 */
export function simulateWalkRun({
  route,
  start,
  cameraYaw = 0,
  variant = 'current',
  sampleDelayMs = 1400,
  segmentTravelCapM = Number.POSITIVE_INFINITY,
  dtMs = 50,
  maxSegments = 200,
  arrivalRadius = 1.2,
  overThresholdM = 1.3,
  speedCapMps = 6,
  failClosed = false,
} = {}) {
  if (!Array.isArray(route) || route.length < 2 || route.some(p => !Array.isArray(p) || p.length !== 2 ||
    !p.every(Number.isFinite))) throw new TypeError('sim route must be finite [x,z] pairs');
  if (![start.x, start.z, cameraYaw, sampleDelayMs, dtMs, maxSegments, arrivalRadius, overThresholdM, speedCapMps]
    .every(Number.isFinite)) throw new TypeError('sim arguments must be finite');
  if (sampleDelayMs <= 0 || dtMs <= 0 || maxSegments <= 0 || arrivalRadius <= 0 || overThresholdM <= 0 || speedCapMps <= 0)
    throw new RangeError('sim timing/radius values must be positive');
  const geometry = createWalkGeometry(route);
  const target = route.at(-1);
  const state = { x: start.x, z: start.z, speed: 0, cameraYaw };
  let lastS = 0;
  const startProj = projectXzWindowed(start.x, start.z, route, 0);
  if (startProj.d > overThresholdM) return failSim('start-out-of-range');
  lastS = startProj.s;
  const segments = [];
  const failures = [];
  let status = 'timeout';
  for (let index = 0; index < maxSegments; index++) {
    const proj = projectXzWindowed(state.x, state.z, route, lastS);
    if (Math.hypot(state.x - target[0], state.z - target[1]) <= arrivalRadius) {
      status = 'arrived';
      break;
    }
    const control = controlStep(geometry, route, state, lastS, variant);
    if (!control) {
      failures.push({ segment: index + 1, reason: 'off-path-controller' });
      status = 'off-path';
      break;
    }
    lastS = control.s;
    const speed = Math.min(control.targetSpeed, speedCapMps);
    if (speed <= 0) {
      failures.push({ segment: index + 1, reason: 'zero-speed' });
      status = 'exhausted';
      break;
    }
    const duration = Math.min(sampleDelayMs / 1000, segmentTravelCapM / speed);
    const steps = Math.max(1, Math.round(duration * 1000 / dtMs));
    const stepDur = duration / steps;
    let maxDev = 0, sumDev = 0;
    const startX = state.x, startZ = state.z;
    let x = startX, z = startZ;
    for (let step = 1; step <= steps; step++) {
      x += control.world.dx * speed * stepDur;
      z += control.world.dz * speed * stepDur;
      const p = projectXzWindowed(x, z, route, lastS);
      maxDev = Math.max(maxDev, p.d);
      sumDev += p.d;
    }
    const end = { x, z };
    const travel = Math.hypot(end.x - startX, end.z - startZ);
    const endProj = projectXzWindowed(x, z, route, lastS);
    const observedExceeded = endProj.d > overThresholdM;
    const trajectoryExceeded = maxDev > overThresholdM;
    segments.push({
      segment: index + 1,
      variant,
      start: { x: startX, z: startZ },
      end: { x: end.x, z: end.z },
      travel: Number(travel.toFixed(3)),
      durationMs: Number((duration * 1000).toFixed(1)),
      sampleDelayMs,
      targetSpeed: Number(speed.toFixed(2)),
      lookahead: Number(control.lookahead.toFixed(2)),
      maxDev: Number(maxDev.toFixed(3)),
      meanDev: Number((sumDev / steps).toFixed(3)),
      endDev: Number(endProj.d.toFixed(3)),
      endS: Number(endProj.s.toFixed(3)),
      observedExceeded,
      trajectoryExceeded,
      trajectoryMaxDev: Number(maxDev.toFixed(3)),
    });
    if (trajectoryExceeded) {
      failures.push({ segment: index + 1, reason: 'trajectory-lateral-exceeded', maxDev: +maxDev.toFixed(3) });
    }
    if (failClosed && observedExceeded) {
      failures.push({ segment: index + 1, reason: 'observed-lateral-exceeded-stop', maxDev: +endProj.d.toFixed(3) });
      status = 'stopped-off-path';
      break;
    }
    state.x = end.x;
    state.z = end.z;
    state.speed = 0;
  }
  const values = segments.map(segment => segment.maxDev);
  return {
    status,
    route,
    start,
    cameraYaw,
    variant,
    failClosed,
    sampleDelayMs,
    segmentTravelCapM: Number.isFinite(segmentTravelCapM) ? segmentTravelCapM : null,
    segments,
    failures,
    aggregate: values.length ? {
      max: +Math.max(...values).toFixed(3),
      mean: +(values.reduce((a, b) => a + b, 0) / values.length).toFixed(3),
      overThreshold: values.filter(value => value > overThresholdM).length,
      totalTravel: +segments.reduce((a, b) => a + b.travel, 0).toFixed(3),
    } : null,
    assumptionLevel: failClosed ? 'observed-fail-closed-idealized' : 'idealized-upper-bound',
    dynamicsAssumptions: [
      'constant speed per segment; ignores acceleration/braking/turn inertia/collision',
      'instant heading alignment; ignores in-place turn time',
      'sample delay is command-to-next-observation latency, not post-UP inertia',
      'segment ends at speed zero before the next control sample',
      failClosed
        ? 'observed-fail-closed: only observation-time lateral exceedance stops the run; still idealized'
        : 'non-fail-closed: trajectory continues past exceedance as an idealized comparison only',
    ],
  };
}

/** 常用内置路线，便于离线扫参复现；无设备或网络访问。 */
export const SCENARIOS = {
  straight: { route: [[0, 0], [20, 0]], start: { x: 0, z: 0 } },
  curve: { route: [[0, 0], [12, 0], [12, 8]], start: { x: 0, z: 0 } },
  fold: { route: [[0, 0], [6, 0], [6, 2], [0, 2]], start: { x: 0, z: 0 } },
  nearTarget: { route: [[0, 0], [2, 0]], start: { x: 0, z: 0 } },
};

/**
 * CLI：node android/tools/sim-walk.mjs --scenario=curve --delays=800,1200,1600
 * 可选 --variant=current|longLookahead --cap=4。只打印 JSON，不写文件。
 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = name => process.argv.find(item => item.startsWith(`--${name}=`))?.slice(`--${name}=`.length);
  const scenario = arg('scenario') ?? 'curve';
  const delays = (arg('delays') ?? '800,1200,1600').split(',').map(Number);
  const variant = arg('variant') ?? 'current';
  const cap = arg('cap') !== undefined ? Number(arg('cap')) : 4;
  const failClosed = arg('fail-closed') === '1' || arg('fail-closed') === 'true';
  const base = SCENARIOS[scenario];
  if (!base || delays.some(n => !Number.isFinite(n) || n <= 0) ||
    (variant !== 'current' && variant !== 'longLookahead')) {
    console.error('usage: node android/tools/sim-walk.mjs --scenario=<straight|curve|fold|nearTarget> ' +
      '--delays=800,1200,1600 [--variant=current|longLookahead] [--cap=4] [--fail-closed=1]');
    process.exit(2);
  }
  const rows = delays.map(sampleDelayMs => simulateWalkRun({
    ...base,
    sampleDelayMs,
    segmentTravelCapM: cap,
    dtMs: 50,
    overThresholdM: 1.3,
    variant,
    failClosed,
  }));
  console.log(JSON.stringify(rows.map(row => ({
    scenario,
    variant: row.variant,
    assumptionLevel: row.assumptionLevel,
    sampleDelayMs: row.sampleDelayMs,
    status: row.status,
    segments: row.segments.length,
    aggregate: row.aggregate,
    failures: row.failures,
    assumptions: row.dynamicsAssumptions,
  })), null, 2));
}
