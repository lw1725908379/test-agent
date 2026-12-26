/**
 * Offline replay for sanitized Android walk-events.jsonl evidence.
 *
 * 用途：读取已完成 run 的脱敏事件，重建路线切换、每段指令/采样/UP/neutral
 * 时间线、路径投影与横向偏离，并用同一批起点/位移做纯几何回放，比较当前
 * 前视与候选长前视/短步限制。只做计算，不访问设备、账号、forward 或网络；
 * 回放结果是记录轨迹上的运动学近似，不是真机安全或碰撞保证。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWalkGeometry } from '../flows/walk-geometry.mjs';

/** 把 JSONL 文本解析为数组；空行忽略，坏行抛出以便调用方 fail-closed。 */
export function parseWalkEvents(text) {
  return String(text ?? '').split(/\r?\n/).filter(Boolean).map((line, index) => {
    try { return JSON.parse(line); }
    catch { throw new Error(`replay-event-invalid-${index + 1}`); }
  });
}

const wrap = value => ((value + 180) % 360 + 360) % 360 - 180;
const wallMs = (a, b) => Math.round(Date.parse(b) - Date.parse(a));

/** 将 XZ 点投影到折线，返回最近横向距离、弧长与总长。 */
export function projectPoint(x, z, points) {
  let best = { d: Infinity, s: 0 };
  let acc = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, , az] = points[i - 1];
    const [bx, , bz] = points[i];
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

/** 返回折线上距起点弧长 s 处的 XZ 点。 */
function pointAtRoute(points, s) {
  let acc = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, , az] = points[i - 1];
    const [bx, , bz] = points[i];
    const len = Math.hypot(bx - ax, bz - az);
    if (!len) continue;
    if (s <= acc + len) {
      const t = Math.max(0, Math.min(1, (s - acc) / len));
      return [ax + (bx - ax) * t, az + (bz - az) * t];
    }
    acc += len;
  }
  const end = points.at(-1);
  return [end[0], end[2]];
}

/** 从起点沿给定世界 bearing 前进 travel 米，返回落点投影。 */
function replayAlong(start, worldBearingDeg, travel, route) {
  const rad = worldBearingDeg * Math.PI / 180;
  const x = start.x + Math.sin(rad) * travel;
  const z = start.z + Math.cos(rad) * travel;
  return { x, z, ...projectPoint(x, z, route) };
}

/**
 * 对脱敏事件做离线回放。返回每段轨迹、重规划事件与候选策略聚合指标；
 * 不修改事件文件，也不做任何设备/网络调用。
 */
export function replayWalkEvents(events) {
  const routes = [];
  let currentRoute = null;
  let segment = null;
  const segments = [];
  const replanEvents = [];
  const cleanupEvents = [];
  for (const event of events) {
    if (event.event === 'route') {
      currentRoute = event.points;
      routes.push({ at: event.at, points: event.points });
    }
    if (event.event === 'stick-requested') {
      segment = { routeIndex: routes.length - 1, at: event.at, start: event.sample, command: event.command };
      segments.push(segment);
    }
    if (event.event === 'motion-observed' && segment) {
      segment.obsAt = event.at;
      segment.observation = event.sample;
      segment.aligned = event.inputAligned;
      segment.sampleDeltaMs = event.sampleDeltaMs;
      segment.ackElapsedMs = event.ackElapsedMs;
    }
    if (event.event === 'hold-closed' && segment) {
      segment.upAt = event.at;
      segment.hold = event;
    }
    if (event.event === 'segment-neutral' && segment) {
      (segment.neutrals ??= []).push({ at: event.at, sample: event.sample });
    }
    if (event.event === 'segment-continued' && segment) {
      segment.continued = event;
      segment = null;
    }
    if (event.event?.startsWith('route-replan')) replanEvents.push(event);
    if (event.event === 'resource-cleanup') cleanupEvents.push(event);
  }

  const lastSByRoute = new Map();
  const rows = [];
  for (const seg of segments) {
    const route = routes[seg.routeIndex]?.points;
    if (!route || !seg.start || !seg.observation || !seg.neutrals?.length) continue;
    const start = seg.start, obs = seg.observation, neutral1 = seg.neutrals[0].sample;
    const geometry = createWalkGeometry(route.map(([x, , z]) => [x, z]));
    let lastS = lastSByRoute.get(seg.routeIndex) ?? 0;
    const step = geometry({ x: start.x, z: start.z, speed: start.speed, cameraYaw: start.cameraYaw }, lastS);
    if (step.ok) lastSByRoute.set(seg.routeIndex, step.s);
    const startProj = projectPoint(start.x, start.z, route);
    const obsProj = projectPoint(obs.x, obs.z, route);
    const neutralProj = projectPoint(neutral1.x, neutral1.z, route);
    const travel = Math.hypot(obs.x - start.x, obs.z - start.z) + Math.hypot(neutral1.x - obs.x, neutral1.z - obs.z);
    const cameraYaw = start.cameraYaw;
    let currentAngle = null, longAngle = null, longL = null;
    if (step.ok) {
      currentAngle = Math.atan2(step.direction.right, step.direction.forward) * 180 / Math.PI;
      longL = Math.min(4, Math.max(step.lookahead, step.targetSpeed * 1.5));
      const [tx, tz] = pointAtRoute(route, startProj.s + longL);
      const worldToAim = Math.atan2(tx - start.x, tz - start.z) * 180 / Math.PI;
      longAngle = wrap(worldToAim - cameraYaw);
    }
    const current = step.ok ? replayAlong(start, cameraYaw + currentAngle, travel, route) : null;
    const longLookahead = step.ok ? replayAlong(start, cameraYaw + longAngle, travel, route) : null;
    const shortTravel = step.ok ? replayAlong(start, cameraYaw + currentAngle, Math.min(travel, 2), route) : null;
    const longShort = step.ok ? replayAlong(start, cameraYaw + longAngle, Math.min(travel, 2), route) : null;
    const neutral2 = seg.neutrals[1]?.sample;
    rows.push({
      segment: rows.length + 1,
      route: seg.routeIndex + 1,
      command: seg.command ? { right: +seg.command.right.toFixed(3), forward: +seg.command.forward.toFixed(3) } : null,
      start: { seq: start.seq, t: start.t, x: start.x, z: start.z, s: +startProj.s.toFixed(3), d: +startProj.d.toFixed(3) },
      observation: { seq: obs.seq, t: obs.t, x: obs.x, z: obs.z, speed: obs.speed, aligned: seg.aligned },
      up: seg.hold ? { elapsedMs: seg.hold.elapsedMs, upWriteVerified: seg.hold.upWriteVerified, reason: seg.hold.holdReason } : null,
      neutral: { seq: neutral1.seq, t: neutral1.t, x: neutral1.x, z: neutral1.z, s: +neutralProj.s.toFixed(3), d: +neutralProj.d.toFixed(3) },
      neutralDrift: neutral2 ? +Math.hypot(neutral2.x - neutral1.x, neutral2.z - neutral1.z).toFixed(3) : null,
      // 区间为“运动样本 → 首条 neutral”。运动样本早于 UP，因此这不是 UP 后
      // 滑行/惯性测量，而是“观测样本晚于输入后仍持续产生的位移”混合量。
      sampleToNeutralM: +Math.hypot(neutral1.x - obs.x, neutral1.z - obs.z).toFixed(3),
      dispM: +Math.hypot(obs.x - start.x, obs.z - start.z).toFixed(3),
      timing: {
        wallCmdToObsMs: seg.obsAt ? wallMs(seg.at, seg.obsAt) : null,
        deviceSampleDeltaMs: seg.sampleDeltaMs ?? null,
        wallObsToUpMs: seg.obsAt && seg.upAt ? wallMs(seg.obsAt, seg.upAt) : null,
        wallUpToNeutral1Ms: seg.upAt && seg.neutrals[0].at ? wallMs(seg.upAt, seg.neutrals[0].at) : null,
        wallNeutral1ToNeutral2Ms: seg.neutrals[1]?.at ? wallMs(seg.neutrals[0].at, seg.neutrals[1].at) : null,
      },
      control: step.ok ? {
        lookaheadM: +step.lookahead.toFixed(2), targetSpeedMps: +step.targetSpeed.toFixed(2),
        offsetDeg: +currentAngle.toFixed(1), longLookaheadM: +longL.toFixed(2), longOffsetDeg: +longAngle.toFixed(1),
      } : { error: step.reason },
      replay: current ? {
        currentD: +current.d.toFixed(3), longLookaheadD: +longLookahead.d.toFixed(3),
        shortTravelD: +shortTravel.d.toFixed(3), longLookaheadShortTravelD: +longShort.d.toFixed(3),
      } : null,
      continued: seg.continued ? { reason: seg.continued.reason, progress: seg.continued.progress } : null,
    });
  }
  const aggregate = {};
  for (const key of ['currentD', 'longLookaheadD', 'shortTravelD', 'longLookaheadShortTravelD']) {
    const values = rows.map(row => row.replay?.[key]).filter(Number.isFinite);
    if (!values.length) continue;
    aggregate[key] = {
      max: +Math.max(...values).toFixed(3),
      mean: +(values.reduce((a, b) => a + b, 0) / values.length).toFixed(3),
      overStartRadius: values.filter(value => value > 1.3).length,
    };
  }
  return {
    routes: routes.map((route, index) => ({ index: index + 1, at: route.at, points: route.points })),
    segments: rows,
    replans: replanEvents,
    cleanup: cleanupEvents,
    aggregate,
  };
}

/** 读取一个 run 目录的 walk-events.jsonl 并回放。 */
export function replayWalkRun(runDir) {
  const file = path.join(runDir, 'walk-events.jsonl');
  return replayWalkEvents(parseWalkEvents(fs.readFileSync(file, 'utf8')));
}

/** CLI：node android/tools/replay-walk-run.mjs --run=<runDir>，只打印 JSON。 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = process.argv.find(item => item.startsWith('--run='));
  const runDir = arg ? arg.slice('--run='.length) : process.argv[2];
  if (!runDir) {
    console.error('usage: node android/tools/replay-walk-run.mjs --run=<runDir>');
    process.exit(2);
  }
  console.log(JSON.stringify(replayWalkRun(runDir), null, 2));
}
