/**
 * video-cast：用例级过程录像（CDP Page.startScreencast → ffmpeg → webm），**自动跳过加载画面**。
 *
 * 为什么不用 Playwright 的 use.video：本仓库 fixture 是 `connectOverCDP` 复用常驻 Chrome，
 * Playwright 只为**自己创建**的 context 录像，外部 context 不录；且 `retain-on-failure` 对
 * 运行时 `test.skip()`（expectedStatus=skipped）也会丢弃视频，而我们的「失败」大多是 data-precondition skip。
 *
 * 做法：
 *   - 用例开始时 attach CDP 会话，`Page.startScreencast`（jpeg / 1920x1080 / q78 / 约 6fps 节流）；
 *   - 另有 400ms 定时器读产品「加载中」判据（与 flows/pending.mjs 同源）：`link.downstream.loading` /
 *     `.loading-screen` 可见 / `pendingH>0` / 未进场景且不在主菜单与州地图。加载中收到帧**记到 l-* 丢弃**，
 *     非加载帧写 `f-*` 作为成片（2026-12-16 用户反馈：前面大部分时间都在加载，要跳过）；
 *   - 帧逐张写系统临时目录（避免 1080p 帧把内存撑爆），上限 2400 帧；停止后只把 `f-*` 交给 ffmpeg 编码；
 *     若录到的全是加载帧（例如用例在加载阶段就 skip），回退用 `l-*` 兜底出片，不会「没视频」；
 *   - 仅当用例状态 **不是 passed** 时编码 `video.webm` 写到用例产物目录，由 runner 收进 `run/shots/` 并同步 COS；
 *     通过用例直接删临时帧；无论成败 finally 清理临时目录。
 *
 * 画质：1920x1080 / jpeg q78 / 约 6fps / vp9 crf30（2026-12-16 用户反馈「视频很模糊」后上调）。
 * ffmpeg 优先用 Playwright 自带（`%LOCALAPPDATA%\\ms-playwright\\ffmpeg-*\\ffmpeg-win64.exe`，
 * 含 libvpx-vp9 + image2pipe + mjpeg），因为 runner 服务账号是 LocalSystem，PATH 里通常没有用户级 ffmpeg；
 * 可用 RN_FFMPEG 显式覆盖。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const MIN_INTERVAL_MS = 160;   // ~6fps 节流
const MAX_FRAMES = 2400;       // 总帧上限（f-* + l-*）
const JPEG_QUALITY = 78;
const MAX_WIDTH = 1920;
const MAX_HEIGHT = 1080;
const CRF = 30;
const LOADING_POLL_MS = 400;
const ENCODE_TIMEOUT_MS = 240_000;

let ffmpegCache;

function findFfmpeg() {
  if (ffmpegCache !== undefined) return ffmpegCache;
  const candidates = [];
  if (process.env.RN_FFMPEG) candidates.push(process.env.RN_FFMPEG);
  const bases = new Set();
  if (process.env.LOCALAPPDATA) bases.add(process.env.LOCALAPPDATA);
  if (process.env.USERPROFILE) bases.add(path.join(process.env.USERPROFILE, "AppData", "Local"));
  // 服务账号 LocalSystem 的 LOCALAPPDATA 不是交互用户目录；扫描 C:\Users\* 找到交互用户下的 ms-playwright（SYSTEM 有 FULL 权限）
  try {
    for (const u of fs.readdirSync("C:\\Users")) bases.add(path.join("C:\\Users", u, "AppData", "Local"));
  } catch { /* ignore */ }
  const found = [];
  for (const base of bases) {
    const dir = path.join(base, "ms-playwright");
    try {
      for (const n of fs.readdirSync(dir)) {
        if (/^ffmpeg-/.test(n)) found.push({ n, p: path.join(dir, n, "ffmpeg-win64.exe") });
      }
    } catch { /* ignore */ }
  }
  // 版本降序：ffmpeg-1011 没有 libvpx-vp9，ffmpeg-1013 才有（2026-12-16 实测）。
  found.sort((a, b) => Number(b.n.replace(/\D/g, "")) - Number(a.n.replace(/\D/g, "")));
  for (const f of found) candidates.push(f.p);
  for (const c of candidates) {
    try { if (fs.existsSync(c)) { ffmpegCache = c; return c; } } catch { /* ignore */ }
  }
  ffmpegCache = null;
  return null;
}

const frameName = (prefix, i) => `${prefix}-${String(i).padStart(6, "0")}.jpg`;

/** 判定页面是否处于「加载中」——与 test/flows/pending.mjs#readPending 同源判据。 */
async function isPageLoading(page) {
  try {
    return await page.evaluate(() => {
      const g = window.__game;
      if (!g) return true; // 尚未 boot
      const d = g.link?.downstream;
      const ls = document.querySelector(".loading-screen");
      const lsVisible = ls ? !(ls.hidden === true || getComputedStyle(ls).display === "none") : false;
      const pendingH = Number(g.pendingH ?? 0);
      const loc = g.loc?.def?.id ?? null;
      const menu = Boolean(document.querySelector("button.rn-pc-main-menu-run-btn, button.rn-start-button, .panel.layout-main"));
      const pins = document.querySelectorAll("button.realm-pin, .rn-pc-rmv-pin, .rn-pc-rm-pin").length;
      if (d?.loading || lsVisible || pendingH > 0) return true;
      if (!loc && !menu && !(pins > 0)) return true; // boot / 切图中
      return false;
    });
  } catch {
    // 导航期 evaluate 抛错 → 视为仍在加载
    return true;
  }
}

/** 开始录屏；失败不抛（返回 {ok:false,error}），不影响用例。 */
export async function startCast(page, { minIntervalMs = MIN_INTERVAL_MS } = {}) {
  const dir = path.join(os.tmpdir(), `rn-video-cast-${process.pid}-${Date.now()}`);
  const state = {
    ok: false, dir, normal: [], loading: [], lastAt: 0, startedAt: Date.now(),
    // 初始按「加载中」处理：第一次轮询返回前收到的帧先归 l-*，避免加载页帧混进成片（实测首帧仍是加载页）。
    cdp: null, error: null, loadingFlag: true, pollTimer: null,
    loadingMs: 0, normalMs: 0, lastTick: Date.now(),
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    const cdp = await page.context().newCDPSession(page);
    state.cdp = cdp;
    // 加载状态轮询（轻量只读 evaluate，与测试自身的 evaluate 并发安全）
    // 同时累计「加载中 / 非加载」时长，用于按非加载时长算编码 fps，让视频真正跳过加载段。
    const tick = () => {
      const now = Date.now();
      const dt = Math.max(0, now - state.lastTick);
      state.lastTick = now;
      isPageLoading(page).then((v) => {
        state.loadingFlag = v;
        if (v) state.loadingMs += dt; else state.normalMs += dt;
      }).catch(() => { state.loadingFlag = true; state.loadingMs += dt; });
    };
    state.pollTimer = setInterval(tick, LOADING_POLL_MS);
    tick(); // 立即探一次，避免开头 400ms 都按加载中丢弃
    cdp.on("Page.screencastFrame", (evt) => {
      try {
        const now = Date.now();
        if (now - state.lastAt >= minIntervalMs && state.normal.length + state.loading.length < MAX_FRAMES) {
          state.lastAt = now;
          const loading = state.loadingFlag;
          const arr = loading ? state.loading : state.normal;
          arr.push(now);
          fs.writeFileSync(path.join(dir, frameName(loading ? "l" : "f", arr.length)), Buffer.from(evt.data, "base64"));
        }
      } catch { /* 单帧写失败不影响录屏 */ } finally {
        // 必须 ack，否则 Chromium 不再推新帧
        cdp.send("Page.screencastFrameAck", { sessionId: evt.sessionId }).catch(() => undefined);
      }
    });
    await cdp.send("Page.enable").catch(() => undefined);
    await cdp.send("Page.startScreencast", {
      format: "jpeg", quality: JPEG_QUALITY, maxWidth: MAX_WIDTH, maxHeight: MAX_HEIGHT, everyNthFrame: 1,
    });
    state.ok = true;
  } catch (e) {
    state.error = String(e?.message ?? e).slice(0, 160);
    try { clearInterval(state.pollTimer); } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  return state;
}

/** 停止录屏并 detach，返回 { ok, dir, files, count, fps, skippedLoading, ms, error }。 */
export async function stopCast(state) {
  if (!state || !state.ok) return { ok: false, dir: state?.dir ?? null, files: [], count: 0, fps: 6, skippedLoading: 0, ms: 0, error: state?.error ?? "cast-not-started" };
  try { clearInterval(state.pollTimer); } catch { /* ignore */ }
  const ms = Date.now() - state.startedAt;
  try { await state.cdp.send("Page.stopScreencast"); } catch { /* ignore */ }
  try { await state.cdp.detach(); } catch { /* ignore */ }
  // 成片优先用非加载帧（f-*）；如果整段都在加载（例如加载阶段就 skip），回退用 l-* 兜底
  const pickNormal = state.normal.length > 0;
  const names = (pickNormal ? state.normal : state.loading).map((t, i) => frameName(pickNormal ? "f" : "l", i + 1));
  const n = names.length;
  // fps 按**非加载时长**算：加载段已丢帧，若仍用首尾时间跨度，会把加载间隙又拉回时长里。
  let fps = 6;
  if (pickNormal && state.normalMs > 0) {
    fps = Math.max(1, Math.min(30, Math.round(n / (state.normalMs / 1000))));
  } else if (n >= 2) {
    const span = state.loading[n - 1] - state.loading[0];
    fps = Math.max(1, Math.min(30, Math.round((n - 1) / Math.max(0.5, span / 1000))));
  }
  return {
    ok: n > 0, dir: state.dir, files: names, count: n, fps,
    skippedLoading: pickNormal ? state.loading.length : 0, ms, error: n > 0 ? null : "no-frames",
  };
}

/** 删除临时帧目录（通过用例 / 编码完成 / 异常时调用）。 */
export function cleanupCast(dir) {
  if (!dir) return;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

/** 把临时帧（文件名数组）编码成 webm；返回 { ok, bytes, error }。 */
export function encodeCast(dir, files, outFile, { fps = 6 } = {}) {
  return new Promise((resolve) => {
    if (!dir || !Array.isArray(files) || !files.length) return resolve({ ok: false, error: "no-frames" });
    const exe = findFfmpeg();
    if (!exe) return resolve({ ok: false, error: "ffmpeg-not-found" });
    try { fs.mkdirSync(path.dirname(outFile), { recursive: true }); } catch { /* ignore */ }
    const args = [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "image2pipe", "-vcodec", "mjpeg", "-r", String(Math.max(1, Math.round(fps))), "-i", "pipe:0",
      "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", String(CRF), "-deadline", "good", "-cpu-used", "4",
      "-pix_fmt", "yuv420p", "-an", outFile,
    ];
    let child;
    try {
      child = spawn(exe, args, { stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
    } catch (e) {
      return resolve({ ok: false, error: String(e?.message ?? e).slice(0, 160) });
    }
    let stderr = "";
    let done = false;
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish({ ok: false, error: `ffmpeg-timeout(${files.length}f)` });
    }, ENCODE_TIMEOUT_MS);
    child.stderr.on("data", (b) => { stderr += b.toString().slice(0, 200); });
    child.on("error", (e) => finish({ ok: false, error: String(e?.message ?? e).slice(0, 160) }));
    child.on("close", (code) => {
      let bytes = 0;
      try { bytes = fs.statSync(outFile).size; } catch { /* ignore */ }
      if (code === 0 && bytes > 0) return finish({ ok: true, bytes });
      finish({ ok: false, error: `ffmpeg-exit-${code}:${stderr.slice(0, 120)}` });
    });
    // 顺序读帧写 pipe；忽略 EPIPE（ffmpeg 提前退出）
    child.stdin.on("error", () => undefined);
    (async () => {
      try {
        for (const name of files) {
          let buf;
          try { buf = fs.readFileSync(path.join(dir, name)); } catch { continue; }
          if (!child.stdin.write(buf)) await new Promise((r) => child.stdin.once("drain", r));
        }
        child.stdin.end();
      } catch { try { child.stdin.end(); } catch { /* ignore */ } }
    })();
  });
}

export { findFfmpeg };
