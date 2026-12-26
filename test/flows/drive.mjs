import { execFileSync } from "node:child_process";
import path from "node:path";

/**
 * 驾驶公共组件（A* 预规划 + Pure Pursuit 闭环跟踪）。
 *
 * 算法留在 tools/recorder/lumine2（技术核心不入库）：
 * - drive-planner.mjs：页面内 A*（circleBlocked + supportY，认桥/避障）+ 视线捷径平滑；
 * - drive-coach.mjs：Pure Pursuit（前视点 L=2.5+0.75|v|）+ 闭环追产品轮角 v.steer + 曲率限速 + 卡住恢复。
 *
 * 本组件只做：参数化、CLI 结果解析、横track 汇总、失败归因、冲线按键保持。
 * spec 不直接 execFileSync。
 */
const REPO = path.resolve(import.meta.dirname, "../..");
const TOOLS = path.join(REPO, "tools/recorder/lumine2");
const DEFAULT_MAP = "recording/maps/motel.json";

const envPort = () => Number(process.env.RN_PORT ?? process.env.RN_CDP_PORT ?? 9380);
const envSlot = () => process.env.RN_SLOT ?? "";

function runTool(script, args, { timeoutMs = 240000 } = {}) {
  const out = execFileSync("node", [path.join(TOOLS, script), ...args], {
    cwd: REPO,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: timeoutMs,
  });
  const lines = out.trim().split("\n").filter(Boolean);
  const parsed = lines.map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
  return { parsed, done: parsed.filter((x) => x.done === true).pop() ?? null };
}

/** A* 预规划：返回 { ok, waypoints, smoothLen, rawLen, sweep, dynamic, map } */
export function planDrivePath({ to, from = null, radius = 1.05, margin = 24, res = 1, map = null, log = null, dynPad = null, noDyn = false, mapSource = null, writeMap = true, extraArgs = [], slot = envSlot(), cdpPort = envPort() } = {}) {
  const args = [
    `--cdp-port=${cdpPort}`, `--slot=${slot}`,
    `--to=${to[0]},${to[1]}`, `--radius=${radius}`, `--margin=${margin}`, `--res=${res}`,
  ];
  if (from) args.push(`--from=${from[0]},${from[1]}`);
  if (map) args.push(`--map=${map}`);
  if (log) args.push(`--log=${log}`);
  if (dynPad !== null) args.push(`--dyn-pad=${dynPad}`);
  if (noDyn) args.push("--no-dyn");
  if (mapSource) args.push(`--map-source=${mapSource}`);
  if (!writeMap) args.push("--no-write-map");
  args.push(...extraArgs); // 调试用：透传 --track-margin / --yaw-spread / --inter-obstacles 等
  const r = runTool("drive-planner.mjs", args);
  const plan = r.parsed.find((x) => Array.isArray(x.waypoints)) ?? null;
  if (!plan) return { ok: false, waypoints: [], reason: "no-plan-output", raw: r.parsed };
  return {
    ok: plan.ok === true,
    waypoints: plan.waypoints,
    smoothLen: plan.smoothLen ?? null,
    rawLen: plan.rawLen ?? null,
    sweep: plan.sweep ?? null,
    dynamic: plan.dynamic ?? null,
    map: plan.map ?? null,
    // 起步外开（pullOut.len / fromYaw）与避障参数（trackMargin / minClearance / yawSpread /
    // inter / rayFalseUsed / usedAttempt / clearanceFloor）必须进证据，否则无法回答「为什么没撞」
    start: plan.start ?? null,
    avoid: plan.avoid ?? null,
    reason: plan.ok === true ? "planned" : "plan-failed",
    raw: plan,
  };
}

/** Pure Pursuit 跟踪：返回 { ok, reason, rec, hits, dyn, map, ms, maxCrossTrack, frames, end } */
export function driveAlong({ waypoints, maxMs = 180000, map = DEFAULT_MAP, log = null, dynPad = null, mapSource = null, extraArgs = [], slot = envSlot(), cdpPort = envPort() } = {}) {
  const wp = (waypoints || []).map(([x, z]) => `${x},${z}`).join(";");
  if (!wp) return { ok: false, reason: "no-waypoints", rec: null, hits: null, dyn: null, inter: null, map: null, ms: null, maxCrossTrack: null, maxCrossTrackAt: null, crossTrackBySegment: [], frames: 0, end: null };
  const args = [`--cdp-port=${cdpPort}`, `--slot=${slot}`, `--waypoints=${wp}`, `--max-ms=${maxMs}`, `--map=${map}`];
  if (log) args.push(`--log=${log}`);
  if (dynPad !== null) args.push(`--dyn-pad=${dynPad}`);
  if (mapSource) args.push(`--map-source=${mapSource}`);
  args.push(...extraArgs);
  const r = runTool("drive-coach.mjs", args, { timeoutMs: maxMs + 60000 });
  const frames = r.parsed.filter((x) => typeof x.step === "number");
  const maxCrossTrack = frames.reduce((m, f) => Math.max(m, Number(f.d) || 0), 0);
  // 分段横 track（按 waypoint 段）+ 最大值出现位置：用于定位是「起步外开段 / 途中 / 近终点」贡献
  const segs = [];
  let acc = 0;
  for (let i = 0; i < (waypoints || []).length - 1; i += 1) {
    const [ax, az] = waypoints[i];
    const [bx, bz] = waypoints[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    segs.push({ seg: i, from: [ax, az], to: [bx, bz], len, s0: acc, s1: acc + len, maxD: 0, frames: 0 });
    acc += len;
  }
  let maxAt = null;
  for (const f of frames) {
    const d = Number(f.d) || 0;
    const s = Number(f.s);
    if (!maxAt || d > maxAt.d) maxAt = { d, s: Number.isFinite(s) ? s : null, x: f.x ?? null, z: f.z ?? null, step: f.step ?? null };
    if (!Number.isFinite(s) || !segs.length) continue;
    const g = segs.find((x) => s >= x.s0 && s <= x.s1) ?? segs[segs.length - 1];
    g.maxD = Math.max(g.maxD, d);
    g.frames += 1;
  }
  const crossTrackBySegment = segs.map((g) => ({
    seg: g.seg, from: g.from, to: g.to, len: +g.len.toFixed(1), maxD: +g.maxD.toFixed(2), frames: g.frames,
  }));
  const done = r.done;
  return {
    ok: done?.ok === true,
    reason: done?.reason ?? "no-done",
    rec: done?.rec ?? null,
    hits: done?.hits ?? null,
    dyn: done?.dyn ?? null,
    inter: done?.inter ?? null,
    map: done?.map ?? null,
    ms: done?.ms ?? null,
    maxCrossTrack: +maxCrossTrack.toFixed(2),
    maxCrossTrackAt: maxAt,
    crossTrackBySegment,
    frames: frames.length,
    end: done?.end ?? null,
  };
}

/** 规划 + 跟踪组合 */
export function driveTo({ to, from = null, radius, margin, maxMs, map = DEFAULT_MAP, planLog = null, driveLog = null, dynPad = null, noDyn = false, mapSource = null, writeMap = true, extraArgs = [], slot, cdpPort } = {}) {
  const plan = planDrivePath({ to, from, radius, margin, map: null, log: planLog, dynPad, noDyn, mapSource, writeMap, extraArgs, slot, cdpPort });
  if (!plan.ok) return { ok: false, stage: "plan", plan, drive: null };
  const drive = driveAlong({ waypoints: plan.waypoints, maxMs, map, log: driveLog, dynPad, mapSource, extraArgs, slot, cdpPort });
  return { ok: drive.ok, stage: drive.ok ? "arrived" : "drive", plan, drive };
}

/**
 * 按住按键直到条件成立（冲线）；finally 保证松开。
 * predicate 抛错（冲线触发页面导航 → evaluate 的 execution context 被销毁）视为「未成立」继续轮询，
 * 避免把导航误判成失败；超时才返回 ok=false，并在 reason 里带上最后一次错误。
 */
export async function holdKeyUntil(page, key, predicate, { timeoutMs = 6000, intervalMs = 300 } = {}) {
  await page.keyboard.down(key);
  const t0 = Date.now();
  let lastError = null;
  try {
    while (Date.now() - t0 < timeoutMs) {
      await page.waitForTimeout(intervalMs);
      let ok = false;
      try {
        ok = await predicate();
      } catch (err) {
        lastError = String(err?.message ?? err).split("\n")[0];
        ok = false;
      }
      if (ok) return { ok: true, ms: Date.now() - t0 };
    }
    return { ok: false, ms: Date.now() - t0, reason: lastError ? `timeout (lastError=${lastError})` : "timeout" };
  } finally {
    await page.keyboard.up(key).catch(() => undefined);
  }
}
