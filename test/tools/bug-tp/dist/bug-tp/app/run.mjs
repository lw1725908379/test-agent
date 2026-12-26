#!/usr/bin/env node
/**
 * bug-tp（隔离版）：起浏览器 + 左上面板。用户自己登录进游戏画面后，再粘贴看板链接、拉取、点传送。
 *
 * 测试在终端输入指令（不必点「出发」）：pull / enter / tp。
 * enter = 接口登录 + resume 进场景；tp = 短连 CDP 执行 GM teleport。空闲不连游戏 CDP。
 */
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import readline from "node:readline";
import { parseBoardLink, tasksToRows, normalizeLocId, locDisplayName } from "./board.mjs";
import { withBoardFetch, withGamePage } from "./lib/cdp-page.mjs";
import { decodeSessionToken } from "./lib/session.mjs";
import { loginByPassword, maskOpenid, ensureRealmForToken, gameOrigin } from "./lib/login.mjs";
import { readTravelState } from "./lib/travel.mjs";
import { tpToPoint, readSceneLoadState, sceneReadyReasons } from "./lib/scene.mjs";

const HERE = import.meta.dirname;
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const m = a.match(/^--([^=]+)(?:=(.*))?$/);
  return m ? [m[1], m[2] ?? true] : [a, true];
}));
const flag = (name) => args[name] === true || args[name] === "true";

function resolveLayout() {
  const exeDir = path.dirname(process.execPath);
  if (fs.existsSync(path.join(exeDir, "app"))) return { root: exeDir, packaged: true };
  if (path.basename(exeDir).toLowerCase() === "runtime" && fs.existsSync(path.join(exeDir, "..", "app"))) return { root: path.resolve(exeDir, ".."), packaged: true };
  return { root: HERE, packaged: false };
}
const LAYOUT = resolveLayout();
const ROOT = LAYOUT.root;
const CONFIG_FILE = args.config ? path.resolve(String(args.config)) : path.join(ROOT, "config.json");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const LOG_DIR = path.join(ROOT, "logs");
fs.mkdirSync(LOG_DIR, { recursive: true });
const LOG_FILE = path.join(LOG_DIR, `bug-tp-${stamp}.log`);
const RESULT_FILE = path.join(LOG_DIR, `bug-tp-${stamp}.result.json`);
const ROWS_FILE = path.join(LOG_DIR, `bug-tp-${stamp}.rows.json`);

const log = (m) => {
  const line = `${new Date().toISOString()} ${m}`;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + "\n"); } catch { /* ignore */ }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readConfig() {
  let file = {};
  try {
    if (fs.existsSync(CONFIG_FILE)) file = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) { log(`[config] 解析失败 ${CONFIG_FILE}: ${String(e?.message ?? e)}`); }
  const pick = (cli, cfgKey, def = undefined) => (args[cli] !== undefined ? args[cli] : (file[cfgKey] !== undefined ? file[cfgKey] : def));
  const cfg = {
    boardUrl: String(pick("board", "boardUrl", "") || "").trim(),
    gameUrl: String(pick("url", "gameUrl", "") || "").trim(),
    token: String(pick("token", "token", "") || "").trim(),
    user: String(pick("user", "user", "") || "").trim(),
    password: String(pick("password", "password", "") || ""),
    realm: pick("realm", "realm", null),
    epoch: pick("epoch", "epoch", null),
    bugCode: pick("accept", "bugCode", "") || "",
    auto: flag("auto") || pick("auto", "auto", false) === true,
    maxBugs: Number(pick("max", "maxBugs", 0)) || 0,
    headless: flag("headless") || file.headless === true,
    port: Number(pick("port", "port", 0)) || 0,
    profileDir: String(pick("profile", "profileDir", "profile") || "profile"),
    chromeChannel: String(pick("channel", "chromeChannel", "chrome") || "chrome"),
    boardCookie: String(pick("board-cookie", "boardCookie", "") || "").trim(),
    loginTimeoutMs: Number(pick("login-timeout", "loginTimeoutMs", 300_000)) || 300_000,
    stayOpenSeconds: Number(pick("stay-open", "stayOpenSeconds", 0)) || 0,
    keepOpen: flag("keep-open") || file.keepOpen === true,
  };
  cfg.profileDir = path.isAbsolute(cfg.profileDir) ? cfg.profileDir : path.join(ROOT, cfg.profileDir);
  return { cfg, fileExists: fs.existsSync(CONFIG_FILE) };
}

/** 有 JWT 直接用；否则 POST /api/realm/login 换 token。不打印 password/token。 */
async function ensureToken(cfg) {
  const dec = cfg.token ? decodeSessionToken(cfg.token) : null;
  const expired = Boolean(dec?.expires && dec.expires * 1000 <= Date.now());
  if (cfg.token && dec?.openid && !expired) {
    return { ok: true, via: "config-token", openid: dec.openid, expires: dec.expires };
  }
  if (expired) log("[login] 配置里的 token 已过期，改走接口登录");
  if (!cfg.user || !cfg.password) {
    return { ok: false, reason: expired ? "token-expired-and-no-password" : "<redacted>" };
  }
  const r = await loginByPassword({ gameUrl: cfg.gameUrl, name: cfg.user, password: cfg.password });
  if (!r.ok) return { ok: false, reason: r.reason, code: r.code ?? null, message: r.message ?? null };
  cfg.token = r.token;
  if (r.activated === false) log(`[login] 账号尚未激活（openid=${maskOpenid(r.openid)}），后续 realm.join 可能 40014`);
  return {
    ok: true,
    via: "api-login",
    openid: r.openid,
    expires: r.expires,
    activated: r.activated,
    tokenLen: r.token.length,
  };
}

const state = { rows: [], index: 0, summary: null, source: null };
let pendingJob = null;
let goWaiter = null;
let gameCdpPort = 0;
let toolCdpPort = 0;

function pickTargets(cfg) {
  const supported = state.rows.filter((r) => r.supported);
  const code = String(cfg.bugCode || "").trim();
  if (!code) return cfg.maxBugs > 0 ? supported.slice(0, cfg.maxBugs) : supported;
  if (code.startsWith("#")) {
    const r = state.rows[Number(code.slice(1)) - 1];
    return r ? [r] : [];
  }
  const hit = state.rows.find((r) => r.code === code);
  return hit ? [hit] : [];
}

/** 直接 Node 请求看板 API（config.boardCookie 提供时免浏览器 SSO）。 */
async function pullBoardByCookie(link, cookie) {
  const info = parseBoardLink(link);
  try {
    const res = await fetch(info.api, {
      headers: { Cookie: cookie, Accept: "application/json" },
      redirect: "follow",
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    let j = null;
    try { j = JSON.parse(text); } catch { /* 可能被重定向到登录页 */ }
    const arr = Array.isArray(j) ? j : (j?.tasks || j?.data?.tasks || null);
    if (!Array.isArray(arr)) return { ok: false, reason: `board-cookie-fail(HTTP ${res.status})` };
    const { rows, stats } = tasksToRows(arr, info.filters);
    return { ok: true, info, rows, stats, via: "cookie" };
  } catch (e) {
    return { ok: false, reason: `board-cookie-error:${String(e?.message ?? e)}` };
  }
}

/** 在浏览器标签页里拉看板（使用 profile 里的 WOA SSO 登录态）。 */
async function pullBoardInBrowser(ctx, link, cfg) {
  const info = parseBoardLink(link);
  const bp = await ctx.newPage();
  await bp.goto(info.url, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => {});
  const t0 = Date.now();
  let warned = false;
  let last = null;
  while (Date.now() - t0 < cfg.loginTimeoutMs) {
    last = await bp.evaluate(async (api) => {
      try {
        const r = await fetch(api, { credentials: "same-origin", cache: "no-store" });
        const text = await r.text();
        try {
          const j = JSON.parse(text);
          const arr = Array.isArray(j) ? j : (j.tasks || j.data?.tasks || []);
          return { ok: Array.isArray(arr), tasks: arr, status: r.status, href: location.href };
        } catch { return { ok: false, status: r.status, href: location.href }; }
      } catch (e) { return { ok: false, error: String(e?.message ?? e), href: location.href }; }
    }, info.api).catch((e) => ({ ok: false, error: String(e?.message ?? e), href: "" }));
    if (last?.ok) {
      const { rows, stats } = tasksToRows(last.tasks, info.filters);
      await bp.close().catch(() => {});
      return { ok: true, info, rows, stats, via: "browser" };
    }
    const offOrigin = last?.href && !last.href.startsWith(info.origin);
    if (!warned && (offOrigin || /passport|login|sso/i.test(last?.href || ""))) {
      log("[board] 需要 WOA 登录：请在打开的浏览器里登录看板（一次即可，profile 会记住）；或在 config.json 的 boardCookie 填入 Cookie 免登录");
      warned = true;
    }
    if (offOrigin) await bp.goto(info.url, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
    await sleep(2000);
  }
  await bp.close().catch(() => {});
  return { ok: false, reason: `board-timeout(${cfg.loginTimeoutMs}ms)` };
}

const CHROME_EXES = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
];

function findChromeExe() {
  return CHROME_EXES.find((p) => fs.existsSync(p)) || null;
}

function findPlaywrightChromium() {
  const home = process.env.LOCALAPPDATA || process.env.HOME || "";
  const roots = [
    path.join(home, "ms-playwright"),
    path.join(ROOT, "node_modules", "playwright-core", ".local-browsers"),
  ];
  const hits = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const name of fs.readdirSync(root)) {
      const exe = path.join(root, name, "chrome-win64", "chrome.exe");
      if (fs.existsSync(exe)) hits.push(exe);
    }
  }
  hits.sort();
  return hits.at(-1) || null;
}

function writeExtToolOrigin(port) {
  const extDir = path.join(HERE, "ext");
  fs.mkdirSync(extDir, { recursive: true });
  fs.writeFileSync(path.join(extDir, "config.js"), `const BUG_TP_TOOL = ${JSON.stringify(`http://127.0.0.1:${port}`)};\n`);
  return extDir;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
    s.on("error", reject);
  });
}

function spawnChrome(exe, chromeArgs) {
  const child = spawn(exe, chromeArgs, { stdio: "ignore", windowsHide: false });
  child.on("error", (e) => log(`[chrome] spawn 失败：${String(e?.message ?? e)}`));
  return child;
}

async function waitDevtools(port, timeoutMs = 25_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return true;
    } catch { /* retry */ }
    await sleep(250);
  }
  return false;
}

function gateFromHref(href) {
  if (!href || !/\/game/i.test(href)) return { ok: false, reason: "not-game", hint: "请打开游戏窗口", href: href || "" };
  try { new URL(href); } catch { return { ok: false, reason: "bad-url", hint: "游戏地址异常", href }; }
  return { ok: true, reason: null, hint: "游戏页", href };
}

function flattenCdpError(e) {
  return String(e?.message ?? e).replace(/^(browserType\.connectOverCDP:\s*)+/g, "").slice(0, 180);
}

/** 点传送时才 evaluate：加载条未结束 / loc 未就绪则拒绝。平时门禁只看 URL。 */
async function readLoadGate(page) {
  const urlGate = gateFromHref(page?.url?.() || "");
  if (!urlGate.ok) return urlGate;
  let snap;
  try {
    snap = await Promise.race([
      page.evaluate(() => {
        const el = document.querySelector(".loading-screen");
        const hidden = !el || el.classList.contains("hidden") || el.hidden === true;
        const g = window.__game;
        const d = g?.link?.downstream;
        return {
          hidden,
          loc: g?.loc?.def?.id ?? null,
          hasGame: Boolean(g),
          player: Boolean(g?.loc?.player && Number.isFinite(g.loc.player.x)),
          pendingH: Number(g?.pendingH ?? 0),
          clientLoading: d?.loading === true,
        };
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error("eval-timeout")), 2500)),
    ]);
  } catch {
    return { ok: false, reason: "loading", hint: "游戏还在加载，请等进度条走完再点传送。" };
  }
  if (!snap.hidden) return { ok: false, reason: "loading", hint: "加载画面还在，请等它消失再点传送。" };
  if (snap.pendingH > 0) return { ok: false, reason: `pending=${snap.pendingH}`, hint: "场景还在构建，请等加载结束再点传送。" };
  if (snap.clientLoading) return { ok: false, reason: "client-loading", hint: "场景还在连接，请稍等再点传送。" };
  if (!snap.hasGame) return { ok: false, reason: "no-runtime", hint: "游戏还没起来。请先点「进游戏」。" };
  if (!snap.loc) return { ok: false, reason: "no-loc", hint: "人还在出发页或州地图，进不了现场。请先点「进游戏」，或在州地图进入对应地点后再传送。" };
  if (!snap.player) return { ok: false, reason: "no-player", hint: "角色还没出现，请等进场景后再传送。" };
  return { ok: true, hint: `人在「${locDisplayName(snap.loc)}」，可以传送同地图缺陷。`, loc: snap.loc };
}

async function pollSceneReady(locId, { timeoutMs = 180_000, tag = "wait" } = {}) {
  const t0 = Date.now();
  let since = null;
  let last = null;
  let beat = 0;
  while (Date.now() - t0 < timeoutMs) {
    let sample = null;
    try {
      sample = await withGamePage(gameCdpPort, (page) => readSceneLoadState(page));
    } catch (e) {
      sample = null;
      last = { reasons: [`cdp:${flattenCdpError(e)}`], pendingH: last?.pendingH ?? null, locId: last?.locId ?? null };
    }
    const reasons = sample ? sceneReadyReasons(sample, locId) : (last?.reasons || ["no-sample"]);
    if (sample) last = { ...sample, reasons };
    const ms = Date.now() - t0;
    if (ms >= beat + 5000) {
      beat = ms;
      log(`[${tag}] ${ms}ms loc=${last?.locId ?? null} pendingH=${last?.pendingH ?? "?"} loading=${last?.clientLoading ?? "?"} ${reasons.join(",") || "clear"}`);
    }
    if (sample && !reasons.length) {
      if (since === null) since = Date.now();
      if (Date.now() - since >= 1500) {
        log(`[${tag}] ready loc=${sample.locId} pendingH=${sample.pendingH} ms=${ms}`);
        return { ready: true, sample, reasons: [], ms };
      }
    } else {
      since = null;
    }
    await sleep(2500);
  }
  return {
    ready: false,
    sample: last,
    reasons: last?.reasons?.length ? last.reasons : ["timeout"],
    ms: Date.now() - t0,
  };
}

const HOW_TO = [
  "不要点游戏里的「出发」。步骤：拉看板 → 进游戏 → 传送到缺陷现场。",
  "拉看板列出缺陷。进游戏会进入州服，等加载条走完。传送把角色送到当前这条的坐标（水平偏差≤2.5米即到位）。",
  "仅当所在地图与缺陷现场地图一致时才会传送。地图不同时不会自动换图（换图会回到出发页），请先在游戏州地图进入对应地点，加载完再点传送。",
  "上一条/下一条只切换列表，不会切换游戏地图。",
].join(" ");

function describeRow(row) {
  if (!row) return "还没有缺陷。请先拉看板。";
  const map = locDisplayName(row.locId, "未知地图");
  const geo = row.x != null ? `X ${row.x}  Y ${row.y}  Z ${row.z}` : "无坐标，这条需人工处理";
  return `#${row.code} ${row.title}\n现场地图：${map}（${row.locId || "-" }）\n坐标：${geo}\n${row.supported ? "用法：先进这个地图，加载结束后再点「传送」。" : `不能自动传送：${row.reason || "无坐标"}`}`;
}

function sceneMismatchHint(row, curLoc) {
  const want = locDisplayName(row.locId);
  const here = locDisplayName(curLoc);
  return `【不能传送】这条缺陷的现场在「${want}」，你现在人在「${here}」。请先在游戏州地图进入「${want}」，等加载条走完，再点传送。本工具不会自动换图，避免回到出发页。`;
}

/** 同场景才 TP。跨图不 leave / 不 travel.go，避免踢回出发页。 */
async function switchToRowScene(page, row) {
  const cur = await readTravelState(page);
  const here = normalizeLocId(cur?.loc);
  const want = normalizeLocId(row.locId);
  if (here && want && here === want) {
    return { ok: true, skipped: "same-scene", from: cur.loc };
  }
  const hint = sceneMismatchHint(row, cur?.loc);
  log(`[go] ${hint}`);
  return { ok: false, skipped: true, reason: "need-scene", hint };
}

async function landTp(page, row, index) {
  const tp = await tpToPoint(page, { x: row.x, y: row.y, z: row.z }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  const pos = tp?.after?.pos ?? null;
  const dist = pos ? +Math.hypot(pos.x - row.x, pos.z - row.z).toFixed(2) : null;
  const sentOk = Boolean(tp?.after) && !["teleport-fail", "eval-err", "no-scene"].includes(String(tp?.reason));
  const landed = { ok: Boolean(sentOk && dist !== null && dist <= 2.5), pos, dist, dy: pos && row.y != null ? +(pos.y - row.y).toFixed(2) : null, tpReason: tp?.reason ?? null };
  const shot = path.join(LOG_DIR, `bug-tp-${stamp}-${row.code || index}.png`);
  await page.screenshot({ path: shot }).catch(() => null);
  await page.waitForTimeout(800).catch(() => {});
  const stay = await readSceneLoadState(page).catch(() => null);
  return { tp, landed, sentOk, stay, shot: fs.existsSync(shot) ? shot : null };
}

function readReqJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); }
      catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}

async function handlePull(cfg, cdpPort, link) {
  const info = parseBoardLink(String(link));
  const raw = cfg.boardCookie
    ? await pullBoardByCookie(String(link), cfg.boardCookie)
    : await withBoardFetch(cdpPort, info, { timeoutMs: cfg.loginTimeoutMs });
  if (!raw.ok) return { ok: false, reason: raw.reason || "board-fail", hint: "看板没拉下来。请检查链接，或在弹出页登录一次公司账号后再拉。" };
  const tasks = raw.tasks || raw.rows;
  if (raw.rows && raw.stats) {
    state.rows = raw.rows; state.index = 0; state.summary = raw.stats; state.source = raw.info?.url || info.url;
    log(`[board] 命中 ${raw.stats.matched} 条（可传送 ${raw.stats.supported} / 需人工 ${raw.stats.unsupported}）`);
    fs.writeFileSync(ROWS_FILE, JSON.stringify({ at: new Date().toISOString(), board: String(link), stats: raw.stats, rows: raw.rows }, null, 2));
    const first = raw.rows[0];
    const hint = `看板 ${raw.stats.matched} 条，其中 ${raw.stats.supported} 条可传送。下一条请先「进游戏」，人到「${locDisplayName(first?.locId, "对应地图")}」后再点传送。`;
    log(`[board] ${hint}`);
    return { ok: true, stats: raw.stats, rows: raw.rows, hint };
  }
  const { rows, stats } = tasksToRows(tasks, info.filters);
  state.rows = rows; state.index = 0; state.summary = stats; state.source = info.url;
  log(`[board] 命中 ${stats.matched} 条（可传送 ${stats.supported} / 需人工 ${stats.unsupported}）`);
  fs.writeFileSync(ROWS_FILE, JSON.stringify({ at: new Date().toISOString(), board: String(link), stats, rows }, null, 2));
  const first = rows[0];
  const hint = `看板 ${stats.matched} 条，其中 ${stats.supported} 条可传送。请先「进游戏」，人到「${locDisplayName(first?.locId, "对应地图")}」后再点传送。`;
  log(`[board] ${hint}`);
  return { ok: true, stats, rows, hint };
}

function pollerSource(toolHttp) {
  const origin = `http://127.0.0.1:${toolHttp}`;
  return `(() => {
    if (window.__bugTpPoll) return;
    const T = ${JSON.stringify(origin)};
    let last = "";
    window.__bugTpPoll = setInterval(async () => {
      try {
        const j = await (await fetch(T + "/api/pending-go")).json();
        const job = j.job;
        if (!job || job.id === last) return;
        last = job.id;
        const row = job.row;
        const g = window.__game && (window.__game.link && window.__game.link.g || window.__game);
        if (!g || !g.backend || !g.backend.gm || !g.backend.gm.teleport) { last = ""; return; }
        await g.backend.gm.teleport(row.x, row.z, row.y);
        await new Promise((r) => setTimeout(r, 900));
        const p = g.me && g.me.pos;
        const pos = p ? { x: +p.x, y: +p.y, z: +p.z } : null;
        const dist = pos ? +Math.hypot(pos.x - row.x, pos.z - row.z).toFixed(2) : null;
        const ok = dist != null && dist <= 2.5;
        await fetch(T + "/api/go-result", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ok, dist, pos, landed: { ok, pos, dist }, row: { code: row.code } }),
        });
      } catch (e) {}
    }, 1000);
  })();`;
}

async function injectPagePoller(port, toolHttp) {
  await withGamePage(port, async (page) => {
    await page.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: pollerSource(toolHttp) });
    await page.cdp.send("Runtime.evaluate", { expression: pollerSource(toolHttp), returnByValue: true }).catch(() => {});
  });
}

async function handleGo(cfg, arg) {
  const index = Number(arg?.index ?? state.index);
  const row = state.rows[index];
  if (!row) return { ok: false, reason: "no-row" };
  state.index = index;
  if (!row.supported) return { ok: false, skipped: true, reason: row.reason, row };
  pendingJob = {
    id: `${Date.now()}-${index}`,
    row,
    gameUrl: cfg.gameUrl,
    realm: cfg.realm,
    epoch: cfg.epoch,
  };
  if (arg?.cdp === true) {
    if (!gameCdpPort) return { ok: false, reason: "no-game-cdp" };
    return runGoViaCdp(cfg, row, index);
  }
  log(`[go] #${row.code} 等待页内执行（12s 无回传则短连 CDP）`);
  const fromPage = await new Promise((resolve) => {
    const onPage = (body) => {
      clearTimeout(timer);
      if (goWaiter !== onPage) return;
      goWaiter = null;
      pendingJob = null;
      resolve(body || { ok: false, reason: "empty-page-result" });
    };
    const timer = setTimeout(() => {
      if (goWaiter !== onPage) return;
      goWaiter = null;
      resolve(null);
    }, 12_000);
    goWaiter = onPage;
  });
  if (fromPage) {
    log(`[go] #${row.code} 页内 ${fromPage.ok ? "OK" : `FAIL ${fromPage.reason}`} ${fromPage.landed ? `偏差=${fromPage.landed.dist}m` : ""}`);
    return fromPage;
  }
  pendingJob = null;
  if (!gameCdpPort) {
    return {
      ok: false,
      reason: "need-inject",
      hint: "游戏窗 F12 → Console 粘贴脚本（点传送时工具会复制）。只需一次，之后传送会自己跑",
    };
  }
  try {
    return await runGoViaCdp(cfg, row, index);
  } catch (e) {
    const reason = flattenCdpError(e);
    log(`[go] FAIL ${reason}`);
    return { ok: false, reason, hint: "短连游戏页失败。请确认已进场景且未点「无响应」里的等待" };
  }
}

async function runGoViaCdp(cfg, row, index) {
  const t0 = Date.now();
  let switched;
  try {
    switched = await withGamePage(gameCdpPort, async (page) => {
      const gate = await readLoadGate(page);
      if (!gate.ok) return { ok: false, reason: `gate:${gate.reason}`, hint: gate.hint, gate };
      return switchToRowScene(page, row);
    });
  } catch (e) {
    const reason = flattenCdpError(e);
    log(`[go] FAIL ${reason}`);
    return { ok: false, reason };
  }
  if (!switched?.ok) {
    log(`[go] #${row.code} CDP FAIL ${switched?.reason ?? "switch"}`);
    return { ...switched, row, ms: Date.now() - t0 };
  }
  const scene = await pollSceneReady(row.locId, { timeoutMs: 180_000, tag: "tp-wait" });
  if (!scene.ready) {
    log(`[go] #${row.code} CDP FAIL scene-not-ready`);
    return { ok: false, reason: `scene-not-ready:${(scene.reasons || []).join(",")}`, row, travel: switched.travel, scene: { reasons: scene.reasons, ms: scene.ms }, hint: "场景还没加载完，请等进度条消失后再点传送。", ms: Date.now() - t0 };
  }
  let land;
  try {
    land = await withGamePage(gameCdpPort, (page) => landTp(page, row, index));
  } catch (e) {
    const reason = flattenCdpError(e);
    log(`[go] FAIL ${reason}`);
    return { ok: false, reason, row, travel: switched.travel, ms: Date.now() - t0 };
  }
  const { tp, landed, sentOk, stay, shot } = land;
  if (sentOk && landed.ok && !stay?.locId) {
    log(`[go] TP 后 loc 空了，画面已回大厅/出发页`);
    return {
      ok: false, row, travel: switched.travel, landed, shot,
      reason: "kicked-to-menu",
      hint: "落点曾有效但随后被踢回出发页",
      ms: Date.now() - t0,
    };
  }
  const ok = Boolean(sentOk && landed.ok && stay?.locId);
  const biz = ok
    ? `【已到现场】#${row.code}「${locDisplayName(row.locId)}」偏差 ${landed.dist}m（≤2.5m 算到位）。请在画面上验收这条缺陷。`
    : `【没到现场】偏差 ${landed?.dist ?? "?"}m。请看游戏是否还在「${locDisplayName(row.locId)}」，加载完再试传送。`;
  log(`[go] ${biz}`);
  log(`[go] #${row.code} CDP ${ok ? "OK" : `FAIL ${tp?.reason ?? "land"}`} ${landed ? `落点=${JSON.stringify(landed.pos)} 偏差=${landed.dist}m` : ""}`);
  return {
    ok, row, travel: switched.travel,
    scene: { ready: true, ms: scene.ms, loc: stay?.locId ?? scene.sample?.locId },
    tp: { ok: tp?.ok ?? false, reason: tp?.reason ?? null, before: tp?.before ?? null, after: tp?.after ?? null },
    landed, shot, hint: biz,
    reason: ok ? null : `tp:${tp?.reason ?? "fail"}${landed.ok ? "" : ` / land:${landed.dist ?? "?"}m`}`,
    ms: Date.now() - t0,
  };
}

function selectRow(arg) {
  const a = String(arg || "").trim();
  if (!a) return state.rows[state.index] || null;
  if (/^\d+$/.test(a) && Number(a) >= 1 && Number(a) <= state.rows.length) {
    state.index = Number(a) - 1;
    return state.rows[state.index];
  }
  const code = a.replace(/^#/, "");
  const i = state.rows.findIndex((r) => r.code === code);
  if (i >= 0) { state.index = i; return state.rows[i]; }
  return null;
}

async function cmdEnter(cfg) {
  if (!gameCdpPort) return { ok: false, reason: "no-game-cdp" };
  const tok = await ensureToken(cfg);
  if (!tok.ok) return { ok: false, reason: `login:${tok.reason}` };
  const joined = await ensureRealmForToken({
    gameUrl: cfg.gameUrl,
    token: cfg.token,
    realm: cfg.realm != null ? String(cfg.realm) : null,
    epoch: cfg.epoch != null ? Number(cfg.epoch) : null,
  });
  if (!joined.ok) return { ok: false, reason: `realm:${joined.reason}` };
  const dec = decodeSessionToken(cfg.token);
  const expires = Number(dec?.expires) || Number(tok.expires) || Math.floor(Date.now() / 1000) + 3600;
  const resume = `${gameOrigin(cfg.gameUrl)}/game/?resume=1&realm=${joined.realm}&epoch=${joined.epoch || 1}`;
  const payload = JSON.stringify({ openid: dec.openid, token: cfg.token, expires: Number(expires) });
  log(`[enter] resume realm=${joined.realm} epoch=${joined.epoch} openid=${maskOpenid(dec.openid)}`);
  try {
    await withGamePage(gameCdpPort, async (page) => {
      await page.cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `try { sessionStorage.setItem("redname.realm.session", ${JSON.stringify(payload)}); } catch (e) {}`,
      });
      await page.goto(resume);
    });
  } catch (e) {
    return { ok: false, reason: `resume:${flattenCdpError(e)}` };
  }
  const scene = await pollSceneReady(null, { timeoutMs: 180_000, tag: "enter" });
  if (!scene.ready) {
    log(`[enter] FAIL loc=${scene.sample?.locId ?? null} pendingH=${scene.sample?.pendingH ?? "?"} ${(scene.reasons || []).join(",")} ms=${scene.ms}`);
    return {
      ok: false,
      loc: scene.sample?.locId ?? null,
      pendingH: scene.sample?.pendingH ?? null,
      reason: `scene-not-ready:${(scene.reasons || []).join(",")}`,
      hint: scene.sample?.failureText || "加载未清（pendingH/加载层/downstream）。不要在加载中 TP",
    };
  }
  const loc = scene.sample.locId;
  const hint = `已进入「${locDisplayName(loc)}」。加载走完后，只有当前缺陷也是这张图才能传送；换图请在游戏州地图自己进，再点传送。`;
  log(`[enter] ${hint}`);
  return { ok: true, loc, pos: scene.sample.pos, pendingH: scene.sample.pendingH, ms: scene.ms, hint };
}

const CMD_HELP = HOW_TO + " 指令：拉看板(pull) | 进游戏(enter) | 传送(tp) | 下一条(next) | 上一条(prev) | 列表(list) | 帮助(help) | 退出(quit)";

async function runCommand(cfg, raw) {
  const line = String(raw || "").trim();
  if (!line) return { ok: true, skipped: true };
  const [cmd, ...rest] = line.split(/\s+/);
  const arg = rest.join(" ").trim();
  const c = cmd.toLowerCase();
  if (c === "help" || c === "?" || c === "帮助") return { ok: true, hint: CMD_HELP };
  if (c === "quit" || c === "exit" || c === "q") return { ok: true, quit: true };
  if (c === "status" || c === "st") {
    const row = state.rows[state.index];
    return { ok: true, matched: state.rows.length, index: state.index, code: row?.code ?? null, locId: row?.locId ?? null, hint: describeRow(row) };
  }
  if (c === "list" || c === "ls") {
    printRows();
    return { ok: true, matched: state.rows.length, supported: state.summary?.supported ?? null, hint: `共 ${state.rows.length} 条，可传送 ${state.summary?.supported ?? 0} 条。选中后先进对应地图再传送。` };
  }
  if (c === "next" || c === "n") {
    if (!state.rows.length) return { ok: false, reason: "no-rows", hint: "还没有缺陷列表，请先拉看板。" };
    state.index = Math.min(state.rows.length - 1, state.index + 1);
    const row = state.rows[state.index];
    const hint = `【下一条】#${row.code} 现场在「${locDisplayName(row.locId)}」。下一条只换列表，不会切游戏地图。请确认人已经在这张图再点传送。`;
    log(`[cmd] ${hint}`);
    return { ok: true, code: row.code, index: state.index, hint };
  }
  if (c === "prev" || c === "p") {
    if (!state.rows.length) return { ok: false, reason: "no-rows", hint: "还没有缺陷列表，请先拉看板。" };
    state.index = Math.max(0, state.index - 1);
    const row = state.rows[state.index];
    const hint = `【上一条】#${row.code} 现场在「${locDisplayName(row.locId)}」。请确认人已经在这张图再点传送。`;
    log(`[cmd] ${hint}`);
    return { ok: true, code: row.code, index: state.index, hint };
  }
  if (c === "use" || c === "sel") {
    const row = selectRow(arg);
    if (!row) return { ok: false, reason: "no-row", hint: "没有这条缺陷。用 list 看编号，或拉看板。" };
    const hint = `已选中 #${row.code}，现场「${locDisplayName(row.locId)}」。先进这个地图，再点传送。`;
    log(`[cmd] ${hint}`);
    return { ok: true, code: row.code, index: state.index, hint };
  }
  if (c === "pull" || c === "拉" || c === "拉取") {
    return handlePull(cfg, toolCdpPort, arg || cfg.boardUrl || "");
  }
  if (c === "enter" || c === "进" || c === "进入") return cmdEnter(cfg);
  if (c === "tp" || c === "go" || c === "传送") {
    if (arg) {
      const row = selectRow(arg);
      if (!row) return { ok: false, reason: "no-row" };
    }
    return handleGo(cfg, { index: state.index, cdp: true });
  }
  return { ok: false, reason: `unknown-cmd:${cmd}`, hint: CMD_HELP };
}

function startToolServer(cfg, ports) {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Private-Network": "true",
  };
  const server = http.createServer(async (req, res) => {
    const send = (code, body, type = "application/json; charset=utf-8") => {
      res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", ...cors });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    try {
      const u = new URL(req.url, "http://127.0.0.1");
      if (req.method === "OPTIONS") {
        res.writeHead(204, cors);
        return res.end();
      }
      if (u.pathname === "/" || u.pathname === "/panel.html") return send(200, fs.readFileSync(path.join(HERE, "panel.html"), "utf8"), "text/html; charset=utf-8");
      if (u.pathname === "/panel.js") return send(200, fs.readFileSync(path.join(HERE, "panel.js"), "utf8"), "text/javascript; charset=utf-8");
      if (u.pathname === "/inject.js") return send(200, pollerSource(server.address().port), "text/javascript; charset=utf-8");
      if (u.pathname === "/api/state") {
        const row = state.rows[state.index];
        return send(200, {
          ok: true, rows: state.rows, index: state.index, summary: state.summary, boardUrl: cfg.boardUrl || "",
          howTo: HOW_TO, card: describeRow(row),
        });
      }
      if (u.pathname === "/api/gate") {
        return send(200, { ok: false, reason: "manual", hint: HOW_TO });
      }
      if (u.pathname === "/api/pending-go") return send(200, { ok: true, job: pendingJob });
      if (u.pathname === "/api/go-result" && req.method === "POST") {
        const body = await readReqJson(req);
        if (body?.retry) return send(200, { ok: true, ignored: true });
        if (goWaiter) goWaiter(body);
        else pendingJob = null;
        return send(200, { ok: true });
      }
      if (u.pathname === "/api/pull" && req.method === "POST") {
        const body = await readReqJson(req);
        return send(200, await handlePull(cfg, ports.tool, body.link || ""));
      }
      if (u.pathname === "/api/go" && req.method === "POST") {
        const body = await readReqJson(req);
        return send(200, await handleGo(cfg, { ...body, cdp: true }));
      }
      if (u.pathname === "/api/cmd" && req.method === "POST") {
        const body = await readReqJson(req);
        return send(200, await runCommand(cfg, body.line || body.cmd || ""));
      }
      return send(404, { ok: false, reason: "not-found" });
    } catch (e) {
      log(`[api] ${String(e?.stack ?? e).slice(0, 300)}`);
      return send(500, { ok: false, reason: String(e?.message ?? e).slice(0, 160) });
    }
  });
  return new Promise((resolve, reject) => {
    const onErr = (e) => {
      if (e.code === "EADDRINUSE") {
        server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
        return;
      }
      reject(e);
    };
    server.once("error", onErr);
    server.listen(18770, "127.0.0.1", () => {
      server.removeListener("error", onErr);
      resolve({ server, port: server.address().port });
    });
  });
}

function printRows() {
  log("[list] 可传送=有坐标且地图受支持。✘ 的需人工。传送前必须人已在同一张图。");
  for (const r of state.rows) {
    log(`  ${r.supported ? "✔" : "✘"} #${r.code} ${locDisplayName(r.locId)} (${r.x}, ${r.y}, ${r.z}) ${r.title}`);
  }
}

async function doctor(cfg) {
  const checks = [];
  const add = (name, ok, detail) => { checks.push({ name, ok }); log(`[doctor] ${ok ? "OK  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };
  add("node >= 18", Number(process.versions.node.split(".")[0]) >= 18, process.versions.node);
  const chromePaths = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome"];
  const chrome = chromePaths.find((p) => fs.existsSync(p));
  add("系统浏览器", Boolean(chrome) || cfg.chromeChannel !== "chrome", chrome ?? "未找到 Chrome/Edge（可配 chromeChannel: msedge）");
  add("config.json", fs.existsSync(CONFIG_FILE), CONFIG_FILE);
  add("boardUrl（可面板粘贴）", true, cfg.boardUrl || "启动后在面板粘贴");
  add("gameUrl", Boolean(cfg.gameUrl), cfg.gameUrl || "未配置");
  if (cfg.gameUrl) {
    try {
      const r = await fetch(cfg.gameUrl, { redirect: "manual", signal: AbortSignal.timeout(8000) }).catch((e) => ({ status: 0, err: String(e?.message ?? e) }));
      add("gameUrl 可达", r.status > 0 && r.status < 500, `HTTP ${r.status}`);
    } catch (e) { add("gameUrl 可达", false, String(e?.message ?? e)); }
  }
  if (cfg.boardUrl) {
    try {
      const info = parseBoardLink(cfg.boardUrl);
      const r = await fetch(info.api, { redirect: "manual", signal: AbortSignal.timeout(8000) }).catch((e) => ({ status: 0, err: String(e?.message ?? e) }));
      add("看板接口可达", r.status === 200 || r.status === 302, `HTTP ${r.status}${r.status === 302 ? (cfg.boardCookie ? "（已配 boardCookie，可免登录）" : "（需浏览器 SSO 或在 config 填 boardCookie）") : ""}`);
    } catch (e) { add("boardUrl", false, String(e?.message ?? e)); }
  }
  const failed = checks.filter((c) => !c.ok);
  log(`[doctor] ${checks.length - failed.length}/${checks.length} 通过`);
  return failed.length === 0;
}

const main = async () => {
  const { cfg, fileExists } = readConfig();
  if (args.config && !fileExists) {
    log(`[args] 配置文件不存在：${CONFIG_FILE}（PowerShell 请用 $env:TEMP\\...，不要用 %TEMP%）`);
    process.exitCode = 2;
    return;
  }
  if (flag("doctor")) { process.exitCode = (await doctor(cfg)) ? 0 : 1; return; }
  if (!cfg.gameUrl && !flag("pull-only") && !flag("login-only")) { log("[args] 未配置 gameUrl（config.json 或 --url）"); process.exitCode = 2; return; }
  log(`[config] ${CONFIG_FILE}`);

  if (flag("login-only")) {
    const tok = await ensureToken(cfg);
    log(`[login] ${tok.ok ? "OK" : "FAIL"} ${JSON.stringify({ via: tok.via ?? null, openid: tok.openid ? maskOpenid(tok.openid) : null, expires: tok.expires ?? null, tokenLen: tok.tokenLen ?? (cfg.token ? cfg.token.length : 0), reason: tok.reason ?? null, code: tok.code ?? null })}`);
    process.exitCode = tok.ok ? 0 : 4;
    return;
  }

  if (flag("pull-only")) {
    if (!cfg.boardUrl) { log("[args] --pull-only 需要 boardUrl"); process.exitCode = 2; return; }
    const pulled = cfg.boardCookie ? await pullBoardByCookie(cfg.boardUrl, cfg.boardCookie) : { ok: false, reason: "pull-only 需要 boardCookie" };
    if (!pulled.ok) { log(`[board] 拉取失败：${pulled.reason}`); process.exitCode = 3; return; }
    state.rows = pulled.rows; state.summary = pulled.stats;
    printRows();
    fs.writeFileSync(ROWS_FILE, JSON.stringify({ at: new Date().toISOString(), board: cfg.boardUrl, stats: pulled.stats, rows: pulled.rows }, null, 2));
    process.exitCode = 0;
    return;
  }

  const exe = findChromeExe();
  if (!exe) { log("[env] 未找到 Chrome/Edge"); process.exitCode = 4; return; }
  const selftest = flag("selftest");
  if (selftest) cfg.profileDir = path.join(HERE, "profile-selftest");
  toolCdpPort = await freePort();
  gameCdpPort = cfg.port || await freePort();
  const { port: toolHttp } = await startToolServer(cfg, { tool: toolCdpPort, game: gameCdpPort });
  writeExtToolOrigin(toolHttp);
  log(`[ui] 工具页 http://127.0.0.1:${toolHttp}/ 看板 :${toolCdpPort} 游戏调试口 :${gameCdpPort}（仅 enter/tp 短连）`);

  const kids = [];
  const finish = (code) => {
    for (const p of kids) try { p.kill(); } catch { /* ignore */ }
    process.exitCode = code;
  };
  process.on("SIGINT", () => { log("[exit] SIGINT"); finish(130); process.exit(); });

  fs.mkdirSync(cfg.profileDir, { recursive: true });
  log(`[game] 游戏窗：${cfg.gameUrl}`);
  log(`[how] ${HOW_TO}`);
  kids.push(spawnChrome(exe, [
    `--user-data-dir=${cfg.profileDir}`,
    `--remote-debugging-port=${gameCdpPort}`,
    "--remote-debugging-address=127.0.0.1",
    "--disable-hang-monitor",
    "--no-first-run", "--no-default-browser-check",
    "--start-maximized", "--window-size=1920,1080",
    cfg.gameUrl,
  ]));
  if (!await waitDevtools(gameCdpPort)) { log(`[env] 游戏调试口未就绪 :${gameCdpPort}`); finish(4); return; }

  const toolProfile = path.join(ROOT, "profile-tool");
  fs.mkdirSync(toolProfile, { recursive: true });
  kids.push(spawnChrome(exe, [
    `--user-data-dir=${toolProfile}`,
    `--remote-debugging-port=${toolCdpPort}`,
    "--remote-debugging-address=127.0.0.1",
    `--app=http://127.0.0.1:${toolHttp}/`,
    "--window-size=440,900", "--window-position=24,80",
    "--no-first-run", "--no-default-browser-check",
  ]));
  if (!await waitDevtools(toolCdpPort)) log(`[env] 工具调试口未就绪 :${toolCdpPort}（看板拉取可能失败）`);

  if (selftest) {
    const r = await runSelftest(cfg, { gameCdp: gameCdpPort, toolCdp: toolCdpPort, toolHttp });
    log(`[selftest] ${r.ok ? "PASS" : "FAIL"} ${JSON.stringify(r)}`);
    fs.writeFileSync(RESULT_FILE, JSON.stringify(r, null, 2));
    finish(r.ok ? 0 : 6);
    process.exit(r.ok ? 0 : 6);
  }

  if (args.cmd) {
    for (const line of String(args.cmd).split(/;|\n/).map((s) => s.trim()).filter(Boolean)) {
      log(`[cmd] > ${line}`);
      const r = await runCommand(cfg, line);
      log(`[cmd] ${r.ok ? "OK" : "FAIL"} ${r.reason || r.hint || ""}`);
      if (r.quit) break;
      if (!r.ok && !r.skipped) { finish(6); process.exit(6); }
    }
    if (!cfg.keepOpen) { finish(0); process.exit(0); }
  }

  log(`[cmd] ${CMD_HELP}`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: "bug-tp> " });
  rl.prompt();
  rl.on("line", async (line) => {
    try {
      const r = await runCommand(cfg, line);
      if (r?.quit) { rl.close(); finish(0); process.exit(0); }
      const extra = r.landed ? ` 偏差=${r.landed.dist}m` : (r.stats ? ` 命中=${r.stats.matched}` : "");
      log(`[cmd] ${r.ok ? "OK" : (r.skipped ? "SKIP" : "FAIL")} ${r.hint || r.reason || r.loc || ""}${extra}`);
    } catch (e) {
      log(`[cmd] FAIL ${flattenCdpError(e)}`);
    }
    rl.prompt();
  });
  await new Promise(() => {});
};

async function runSelftest(cfg, ports) {
  const out = { ok: false, clickable: null, board: null, tp: null, cross: null };
  log("[selftest] 1/4 空闲 8s 后测 requestAnimationFrame（主线程是否被钉死）");
  await sleep(8000);
  try {
    const alive = await withGamePage(ports.gameCdp, (page) => page.evaluate(() => new Promise((r) => {
      const t = setTimeout(() => r({ alive: false }), 2000);
      requestAnimationFrame(() => { clearTimeout(t); r({ alive: true, t: performance.now() }); });
    })));
    out.clickable = Boolean(alive?.alive);
    log(`[selftest] clickable=${out.clickable} t=${alive?.t ?? null}`);
  } catch (e) {
    out.clickable = false;
    log(`[selftest] clickable FAIL clickable:${flattenCdpError(e)}（指令不依赖点击，继续）`);
  }

  log("[selftest] 2/4 拉取看板");
  const pulled = await handlePull(cfg, ports.toolCdp, cfg.boardUrl);
  out.board = {
    ok: Boolean(pulled?.ok),
    matched: pulled?.stats?.matched ?? 0,
    supported: pulled?.stats?.supported ?? 0,
    first: pulled?.rows?.[0] ? { code: pulled.rows[0].code, locId: pulled.rows[0].locId, x: pulled.rows[0].x, y: pulled.rows[0].y, z: pulled.rows[0].z, supported: pulled.rows[0].supported } : null,
    reason: pulled?.reason ?? null,
  };
  log(`[selftest] board ${JSON.stringify(out.board)}`);
  if (!pulled?.ok || !out.board.matched || !out.board.first?.code || out.board.first.x == null) {
    out.reason = `board:${pulled?.reason || "incomplete"}`;
    return out;
  }

  log("[selftest] 3/4 enter + 同场景 roam TP");
  const roam = state.rows.find((r) => r.supported && r.locId === "roam") || state.rows.find((r) => r.supported);
  if (!roam) { out.reason = "no-supported-row"; return out; }
  const entered = await cmdEnter(cfg);
  if (!entered.ok) {
    out.reason = `enter:${entered.reason}`;
    log(`[selftest] ${out.reason}`);
    return out;
  }
  const go = await handleGo(cfg, { index: state.rows.indexOf(roam), cdp: true });
  out.tp = {
    ok: Boolean(go?.ok),
    code: roam.code,
    locId: roam.locId,
    dist: go?.landed?.dist ?? go?.dist ?? null,
    pos: go?.landed?.pos ?? go?.pos ?? null,
    reason: go?.reason ?? null,
  };
  log(`[selftest] roam-tp ${JSON.stringify(out.tp)}`);
  if (!go?.ok || out.tp.dist == null || out.tp.dist > 2.5) {
    out.reason = `tp:${go?.reason || "land"}`;
    return out;
  }

  const motel = state.rows.find((r) => r.supported && normalizeLocId(r.locId) === "motel");
  if (!motel) {
    out.ok = Boolean(out.board.ok && go?.ok);
    return out;
  }
  log("[selftest] 4/4 跨图不自动 leave：应提示先切图");
  const cross = await handleGo(cfg, { index: state.rows.indexOf(motel), cdp: true });
  out.cross = { ok: false, skipped: Boolean(cross?.skipped), reason: cross?.reason ?? null, hint: cross?.hint ?? null };
  log(`[selftest] motel ${JSON.stringify(out.cross)}`);
  out.ok = Boolean(out.board.ok && go?.ok && cross?.reason === "need-scene");
  if (!out.ok) out.reason = out.reason || `cross:${cross?.reason || "expected-need-scene"}`;
  return out;
}

main().catch((e) => { log(`[fatal] ${e?.stack ?? e}`); process.exitCode = 1; });
