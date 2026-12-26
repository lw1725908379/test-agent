#!/usr/bin/env node
/**
 * instance-runner：并发实例的**启动器 + 同步器**。
 *
 * 目标：多账号多 agent 并发跑测提高效率，但**最后只保留一个现场环境**；
 * 结果不急着进平台/COS，先落实例目录，收尾时再同步。
 *
 * 隔离靠 `RN_INSTANCE_HOME`（见 `test/instance-paths.mjs`）：未设置时全部回落生产路径，
 * 因此本脚本对生产 runner **零影响**——它只在显式传入 `--instance` 时才创建隔离实例。
 *
 * 用法：
 *   # 1) 起一个隔离实例（占用一个账号 + 一个 CDP 端口 + 一个 runner 端口）
 *   node test/scripts/instance-runner.mjs start \
 *     --instance=<名字> --account=rn_qa_212 --cdp=9391 --port=8791
 *
 *   # 2) 查看实例
 *   node test/scripts/instance-runner.mjs status
 *
 *   # 3) 收尾：把实例已完成的 run 同步进现场环境（run 目录 + SQLite），然后停掉实例
 *   node test/scripts/instance-runner.mjs sync   --instance=<名字>
 *   node test/scripts/instance-runner.mjs stop   --instance=<名字>
 *   node test/scripts/instance-runner.mjs destroy --instance=<名字> --yes
 *
 * 账号从 `.secrets/account-pool.json` 读（已 gitignore）；本脚本**不打印密码**，
 * 只把凭据通过子进程环境变量传递。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEST = path.resolve(HERE, "..");
const REPO = path.resolve(TEST, "..");
const INSTANCES_ROOT = path.join(REPO, ".runs", "instances");
const POOL_FILE = path.join(REPO, ".secrets", "account-pool.json");
const LEASES = path.join(REPO, "docs", "tmp", "queue", "account-leases");

const argv = process.argv.slice(2);
const cmd = argv[0] || "";
const argOf = (name, def = null) => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return def;
  const eq = hit.indexOf("=");
  return eq < 0 ? true : hit.slice(eq + 1);
};
const has = (name) => argv.includes(`--${name}`);

const log = (...p) => console.log(...p);
const fail = (msg, code = 1) => { console.error(`[instance] ${msg}`); process.exit(code); };

const readJson = (p, fallback = null) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return fallback; } };
const writeJson = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2)); };

const safeName = (s) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(String(s || ""));
const homeOf = (name) => path.join(INSTANCES_ROOT, name);
const metaOf = (name) => path.join(homeOf(name), "instance.json");

function loadPool() {
  const pool = readJson(POOL_FILE, null);
  if (!pool?.accounts?.length) fail(`账号池不可用：${POOL_FILE}（需先建池）`);
  return pool;
}

function leasePath(accountId) { return path.join(LEASES, `${accountId}.lease.json`); }

/** 独占租用账号（flag:'wx'）；已被租用则返回 null。 */
function acquireLease(accountId, agent, purpose) {
  fs.mkdirSync(LEASES, { recursive: true });
  const p = leasePath(accountId);
  try {
    fs.writeFileSync(p, JSON.stringify({ accountId, agent, purpose, leasedAt: new Date().toISOString() }), { flag: "wx" });
    return p;
  } catch (e) {
    if (e?.code === "EEXIST") return null;
    throw e;
  }
}

function releaseLease(accountId) {
  try { fs.rmSync(leasePath(accountId), { force: true }); return true; } catch { return false; }
}

function listInstances() {
  if (!fs.existsSync(INSTANCES_ROOT)) return [];
  return fs.readdirSync(INSTANCES_ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({ name: d.name, meta: readJson(metaOf(d.name), null) }))
    .filter((x) => x.meta);
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}

/**
 * 首登并写实例会话包（bootstrap 是 token-only，缺 bundle 直接 seed:no-token）。
 * 走产品 `POST /api/realm/login`（与 UI 登录同一链路）；凭据只经请求体，不打印。
 */
async function seedSessionBundle(acc, home) {
  const H = {
    "Content-Type": "application/json",
    "X-Redname-Client-Version": "0.1.0",
    "X-Redname-Client-Proto": "83",
    "X-Redname-Client-Platform": "web",
    "X-Redname-Client-Channel": "web",
    "X-Redname-Ace-Platform": "2",
    "X-Redname-Device-Id": crypto.randomUUID(),
  };
  let res;
  try {
    res = await fetch(`${acc.baseUrl}/api/realm/login`, {
      method: "POST", headers: H,
      body: JSON.stringify({ name: acc.id, password: acc.password, op_id: crypto.randomUUID() }),
    });
  } catch (e) {
    return { ok: false, reason: `network:${String(e?.message ?? e).slice(0, 80)}` };
  }
  const j = await res.json().catch(() => null);
  const d = j?.data ?? j ?? {};
  if (!d?.token || !d?.openid) return { ok: false, reason: `login-${j?.code ?? res.status}` };
  if (d.openid !== acc.openid) return { ok: false, reason: "openid-mismatch（清单与实际不符，拒绝使用）" };
  const file = path.join(home, "session", "game-session.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    openid: d.openid, token: d.token, expires: Number(d.expires) || null,
    realm: acc.realm ?? null, epoch: acc.epoch ?? null, scene: null,
    savedAt: new Date().toISOString(),
  }), { mode: 0o600 });
  return { ok: true, openid: d.openid };
}

/* ───────────────────────── start ───────────────────────── */
async function start() {
  const name = argOf("instance");
  if (!safeName(name)) fail("--instance 必填，且只能含字母数字 . _ -");
  const existingMeta = readJson(metaOf(name), null);
  // 无副作用前置门禁：禁止 headed 启动跑测（2026-12-19 用户口径）。
  // restart 内部调用 start() 不带 flag，此时从已停止实例的 meta.headless 继承。
  if (!has("headless") && existingMeta?.headless !== true) fail("禁止 headed 启动跑测（2026-12-19 用户口径）：请显式传 --headless");
  if (existingMeta) {
    if (pidAlive(existingMeta.runnerPid) || pidAlive(existingMeta.chromePid)) fail(`实例存活：${name}（先 stop/destroy）`);
    // 复用已停止实例：清理已退出的旧进程与自己的旧 lease，保留证据目录/DB（支持 supervisor 自动拉起）
    if (existingMeta.runnerPid) killTree(existingMeta.runnerPid);
    if (existingMeta.chromePid) killTree(existingMeta.chromePid);
    try {
      const cur = readJson(leasePath(existingMeta.accountId), null);
      if (cur && cur.purpose === `instance:${name}`) fs.rmSync(leasePath(existingMeta.accountId), { force: true });
    } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 1_200));
    log(`[instance] 复用已停止实例 ${name}（旧 runner/chrome 已退出，证据目录保留）`);
  }
  const accountId = argOf("account") || existingMeta?.accountId || null;
  const cdp = Number(argOf("cdp", 0) || existingMeta?.cdp || 0);
  const port = Number(argOf("port", 0) || existingMeta?.port || 0);
  const agent = argOf("agent") || existingMeta?.agent || `agent-${name}`;
  if (!accountId) fail("--account 必填（账号池里的 id）");
  if (!Number.isInteger(cdp) || cdp < 1024 || cdp > 65535) fail("--cdp 必填（1024-65535）");
  if (!Number.isInteger(port) || port < 1024 || port > 65535) fail("--port 必填（1024-65535）");

  const pool = loadPool();
  let acc = pool.accounts.find((a) => a.id === accountId);
  if (!acc) {
    // 兜底：允许使用 test/.env.local 当前账号（如 lane-c QA010）；凭据只读入内存，不落日志/不写回池。
    const envFile = path.join(TEST, ".env.local");
    const envMap = {};
    if (fs.existsSync(envFile)) for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) { const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m) envMap[m[1]] = m[2].replace(/^["']|["']$/g, ""); }
    if (envMap.RN_USER === accountId && envMap.RN_PASSWORD) {
      acc = { id: accountId, alias: accountId, password: envMap.RN_PASSWORD, openid: envMap.RN_OPENID || "", baseUrl: (envMap.RN_BASE_URL || "https://rn-test.zaohua.top").replace(/\/game\/?$/, ""), realm: envMap.RN_REALM || null, epoch: null, state: "ready" };
      log(`[instance] 账号 ${accountId} 不在 account-pool，使用 test/.env.local 兜底（realm ${acc.realm || "auto"}）`);
    }
  }
  if (!acc) fail(`账号池里没有 ${accountId}`);
  // intro 账号默认拒绝：realm.join 被 32003 拦、GM 也无法快进，跑非序章用例必然失败。
  // 仅「序章转 ready」场景显式放行（--allow-intro），此时实例只用于跑产品序章。
  if (acc.state !== "ready" && !has("allow-intro")) {
    fail(`账号 ${accountId} 状态为 ${acc.state}（非 ready）：intro 账号 realm.join 会被 32003 拦、GM 也无法快进，只能先走产品序章；确属「序章转 ready」用途请加 --allow-intro`);
  }

  // 端口占用检查（CDP + runner）
  for (const [label, p] of [["CDP", cdp], ["runner", port]]) {
    try {
      const r = await fetch(`http://127.0.0.1:${p}/json/version`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) fail(`${label} 端口 ${p} 已被占用`);
    } catch { /* 未监听 = 可用 */ }
  }

  const lease = acquireLease(accountId, agent, `instance:${name}`);
  if (!lease) fail(`账号 ${accountId} 已被其它 agent 租用（${leasePath(accountId)}）`);

  const home = homeOf(name);
  fs.mkdirSync(home, { recursive: true });
  const profile = path.join(home, "chrome-profile");

  const meta = {
    name, agent, accountId, alias: acc.alias, openid: acc.openid, baseUrl: acc.baseUrl,
    realm: acc.realm, epoch: acc.epoch,
    cdp, port, home, profile,
    createdAt: new Date().toISOString(),
    runnerPid: null, chromePid: null,
  };
  writeJson(metaOf(name), meta);
  log(`[instance] 已租用账号 ${acc.id}（${acc.alias}，realm ${acc.realm}/e${acc.epoch}）`);
  log(`[instance] 实例目录 ${home}`);

  // 0) 首登写实例会话包：bootstrap 是 token-only，没有 bundle 直接 seed:no-token。
  //    走产品登录接口（与 UI 同一链路），凭据只经请求体传递，不落日志。
  const seeded = await seedSessionBundle(acc, home);
  if (!seeded.ok) fail(`首登失败：${seeded.reason}（账号 ${acc.id}）`);
  log(`[instance] 会话包已就绪（openid ${String(seeded.openid).slice(0, 10)}…）`);

  // 1) 拉起浏览器（独立 profile + CDP 端口）
  //    2026-12-19 用户口径：禁止 headed 启动跑测，一律 headless 后台跑。
  //    全新启动必须显式 --headless；restart 复用已停止实例时从 meta.headless 继承，
  //    避免 supervisor 的 session-refresh restart 把 headless 实例切成有头。
  //    --viewport=1920x1080 与 launcher 的 --headless 减负（不传 --fullscreen）。
  //
  //    --enter 只给 ready 账号：它会点主菜单「出发 → 进入州地地图」，
  //    intro 账号点这个会触发 realm.join 被 32003 拒，launcher 在 90s 循环里反复重试，
  //    页面卡在主菜单、渲染进程跑到 700 CPU 秒 / 10.4 GB，CDP 随之超时。
  //    intro 账号不传 --enter，交给 session-bootstrap 走 `realm:intro` →
  //    `?resume=1&realm-scene=prison&realm=intro&epoch=1`（session-bootstrap.mjs:417-421）。
  //    登录一律走 API（上面 seedSessionBundle），不依赖任何 UI 登录/出发点击。
  const headless = has("headless") || existingMeta?.headless === true;
  const enter = acc.state === "ready";
  const chromeLog = path.join(home, "chrome.log");
  fs.mkdirSync(path.dirname(chromeLog), { recursive: true });
  const chromeOut = fs.openSync(chromeLog, "a");
  const chrome = spawn(process.execPath, [
    path.join(REPO, "tools/recorder/lumine2/launch-game-chrome.mjs"),
    `--profile=${profile}`, `--cdp-port=${cdp}`, "--viewport=1920x1080", `--url=${acc.baseUrl}/game`,
    ...(enter ? ["--enter"] : []),
    ...(headless ? ["--headless"] : []),
  ], { cwd: REPO, detached: true, stdio: ["ignore", chromeOut, chromeOut] });
  chrome.unref();
  meta.chromePid = chrome.pid;
  meta.headless = headless;
  meta.enter = enter;
  meta.chromeLog = chromeLog;
  if (!enter) log(`[instance] intro 账号不传 --enter（避免点「出发」触发 realm.join 32003 卡死）`);

  // 2) 拉起隔离 runner（RN_INSTANCE_HOME 让 runs/lock/db 全部落实例目录）
  const env = {
    ...process.env,
    RN_INSTANCE_HOME: home,
    RN_RUNNER_PORT: String(port),
    RN_PORT: String(cdp),
    RN_PROFILE: profile,
    RN_BASE_URL: `${acc.baseUrl}/game`,
    RN_USER: acc.id,
    RN_PASSWORD: acc.password,
    RN_OPENID: acc.openid,
    RN_REALM: String(acc.realm ?? ""),
    RN_AUTH_MODE: "user",
  };
  const runner = spawn(process.execPath, [path.join(TEST, "runner", "server.mjs")], {
    cwd: TEST, env, detached: true, stdio: "ignore",
  });
  runner.unref();
  meta.runnerPid = runner.pid;
  writeJson(metaOf(name), meta);

  // 3) 等 runner 健康
  const deadline = Date.now() + 60_000;
  let ok = false;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) { ok = true; break; }
    } catch { /* 继续等 */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!ok) {
    log(`[instance] 警告：runner 60s 内未就绪，检查 ${home} 与端口 ${port}`);
  } else {
    log(`[instance] runner 就绪 http://127.0.0.1:${port}  CDP :${cdp}`);
  }
  log(`[instance] 跑测：curl -X POST http://127.0.0.1:${port}/api/runs -H 'content-type: application/json' -d '{"ids":["ROW-xxx"]}'`);
  log(`[instance] 收尾：node test/scripts/instance-runner.mjs sync --instance=${name} && node test/scripts/instance-runner.mjs stop --instance=${name}`);
}

/* ───────────────────────── status ───────────────────────── */
function status() {
  const list = listInstances();
  if (!list.length) { log("[instance] 当前无实例"); return; }
  for (const { name, meta } of list) {
    const runs = path.join(meta.home, "runner", "runs");
    const n = fs.existsSync(runs) ? fs.readdirSync(runs).length : 0;
    log(`${name}  account=${meta.accountId} cdp=${meta.cdp} port=${meta.port} runner=${pidAlive(meta.runnerPid) ? "alive" : "dead"} chrome=${pidAlive(meta.chromePid) ? "alive" : "dead"} runs=${n}`);
  }
}

/* ───────────────────────── sync ───────────────────────── */
function toMs(iso) { const n = Date.parse(String(iso || "")); return Number.isFinite(n) ? n : null; }

/**
 * 把实例已完成的 run 同步进现场环境：复制 run 目录 + upsert 现场 SQLite。
 * 只同步 finished 的 run；running 的跳过（避免把半截结果写进现场）。
 */
function sync() {
  const name = argOf("instance");
  if (!safeName(name)) fail("--instance 必填");
  const meta = readJson(metaOf(name), null);
  if (!meta) fail(`实例不存在：${name}`);

  const srcRuns = path.join(meta.home, "runner", "runs");
  if (!fs.existsSync(srcRuns)) fail(`实例无 run 目录：${srcRuns}`);
  const onlyPassed = has("only-passed");
  const passEvidenceOk = (rec, runDir) => {
    if (rec?.status !== "passed") return false;
    const cases = Array.isArray(rec.cases) ? rec.cases : [];
    if (!cases.length || cases.some((c) => c.status !== "passed")) return false;
    if (Number(rec.passed || 0) < 1 || Number(rec.failed || 0) > 0 || Number(rec.skipped || 0) > 0) return false;
    const shotDir = path.join(srcRuns, runDir, "shots");
    return cases.every((c) => {
      const steps = Array.isArray(c.steps) ? c.steps : [];
      const shots = Array.isArray(c.shots) ? c.shots : [];
      if (!steps.length || !shots.length) return false;
      return shots.every((s) => {
        const name = typeof s === "string" ? s : s?.name;
        if (!name) return false;
        try { return fs.statSync(path.join(shotDir, name)).size > 1024; } catch { return false; }
      });
    });
  };
  const dstRuns = path.join(TEST, "runner", "runs");
  fs.mkdirSync(dstRuns, { recursive: true });
  const dbFile = path.join(TEST, "runner", "tasks.db");
  const db = new DatabaseSync(dbFile);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");

  const upsertRun = db.prepare(`
    INSERT INTO runs (id, batch_id, name, task_name, status, ids_json, total, passed, failed, skipped,
                      started_at, finished_at, duration_ms, log_path, error, trigger, debug, pid, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      status=excluded.status, total=excluded.total, passed=excluded.passed,
      failed=excluded.failed, skipped=excluded.skipped,
      finished_at=coalesce(excluded.finished_at, runs.finished_at),
      duration_ms=coalesce(excluded.duration_ms, runs.duration_ms),
      error=CASE WHEN excluded.error IS NULL THEN runs.error ELSE excluded.error END
  `);
  const upsertCase = db.prepare(`
    INSERT INTO run_cases (run_id, case_id, name, module, status, duration_ms, steps_json, shots_json, error)
    VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(run_id, case_id) DO UPDATE SET
      name=excluded.name, module=excluded.module, status=excluded.status,
      duration_ms=excluded.duration_ms, steps_json=excluded.steps_json,
      shots_json=excluded.shots_json, error=excluded.error
  `);

  let synced = 0;
  let skipped = 0;
  let filtered = 0;
  for (const dir of fs.readdirSync(srcRuns, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const rec = readJson(path.join(srcRuns, dir.name, "run.json"), null);
    if (!rec) continue;
    if (rec.status === "running" || !rec.finishedAt) { skipped += 1; continue; }
    if (onlyPassed && !passEvidenceOk(rec, dir.name)) { filtered += 1; continue; }
    const dst = path.join(dstRuns, dir.name);
    fs.rmSync(dst, { recursive: true, force: true });
    fs.cpSync(path.join(srcRuns, dir.name), dst, { recursive: true });
    upsertRun.run(
      rec.id, rec.batchId || rec.batch || null, rec.name || null, rec.taskName || null,
      rec.status || "unknown", JSON.stringify(rec.ids || []),
      Number(rec.total) || 0, Number(rec.passed) || 0, Number(rec.failed) || 0, Number(rec.skipped) || 0,
      toMs(rec.startedAt), toMs(rec.finishedAt), Number(rec.durationMs) || null,
      path.join(dstRuns, rec.id, "run.log"), rec.error || null,
      rec.trigger || null, rec.debug ? 1 : 0, null, toMs(rec.startedAt) || Date.now(),
    );
    for (const c of rec.cases || []) {
      upsertCase.run(
        rec.id, c.id || "", c.name || null, c.module || null, c.status || "wait",
        Number(c.durationMs) || null, JSON.stringify(c.steps || []), JSON.stringify(c.shots || []), c.error || null,
      );
    }
    synced += 1;
  }
  db.close();
  log(`[instance] 同步完成：${synced} 个 run 已进现场环境（跳过未完成 ${skipped} 个${onlyPassed ? `，仅通过策略过滤 ${filtered} 个` : ""}）`);
  log(`[instance] 现场 run 目录：${dstRuns}`);
  if (synced) log("[instance] 平台与 COS 会按各自节奏消费（RnCosSync 轮询 run 目录；门户读 SQLite）");
}

/* ───────────────────────── stop / destroy ───────────────────────── */
/**
 * 杀进程树：launcher 会派生整棵 Chrome 进程树，只 kill launcher pid 会留下孤儿 Chrome
 * （2026-12-16 实测泄漏 9 个进程、占满内存）。Windows 用 taskkill /T /F 递归杀。
 */
function killTree(pid) {
  if (!pidAlive(pid)) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
      return;
    } catch { /* 退回 process.kill */ }
  }
  try { process.kill(pid); } catch { /* ignore */ }
}

async function restart() {
  const name = argOf("instance");
  if (!safeName(name)) fail("--instance 必填");
  const meta = readJson(metaOf(name), null);
  if (!meta) {
    log(`[instance] 实例不存在：${name}，转为全新启动`);
    await start();
    return;
  }
  killTree(meta.runnerPid);
  killTree(meta.chromePid);
  try {
    const cur = readJson(leasePath(meta.accountId), null);
    if (cur && cur.purpose === `instance:${name}`) fs.rmSync(leasePath(meta.accountId), { force: true });
  } catch { /* ignore */ }
  meta.runnerPid = null;
  meta.chromePid = null;
  writeJson(metaOf(name), meta);
  await new Promise((r) => setTimeout(r, 1_500));
  log(`[instance] 重启实例 ${name}（旧 runner/chrome 已终止/释放租约）`);
  await start();
}

function stop() {
  const name = argOf("instance");
  if (!safeName(name)) fail("--instance 必填");
  const meta = readJson(metaOf(name), null);
  if (!meta) fail(`实例不存在：${name}`);
  killTree(meta.runnerPid);
  killTree(meta.chromePid);
  try {
    const cur = readJson(leasePath(meta.accountId), null);
    if (cur && cur.purpose === `instance:${name}`) fs.rmSync(leasePath(meta.accountId), { force: true });
  } catch { /* ignore */ }
  log(`[instance] 已停止 ${name}（runner pid=${meta.runnerPid} chrome pid=${meta.chromePid}），账号 ${meta.accountId} 租约已释放`);
  log(`[instance] 实例目录保留：${meta.home}（确认结果已同步后再 destroy）`);
}

function destroy() {
  const name = argOf("instance");
  if (!safeName(name)) fail("--instance 必填");
  if (!has("yes")) fail("destroy 会删除实例目录（含证据），确认后加 --yes");
  const meta = readJson(metaOf(name), null);
  if (!meta) fail(`实例不存在：${name}`);
  killTree(meta.runnerPid);
  killTree(meta.chromePid);
  releaseLease(meta.accountId);
  fs.rmSync(meta.home, { recursive: true, force: true });
  log(`[instance] 已销毁 ${name}，账号 ${meta.accountId} 租约已释放`);
}

const commands = { start, restart, status, sync, stop, destroy };
if (!commands[cmd]) {
  log("用法：node test/scripts/instance-runner.mjs <start|restart|status|sync|stop|destroy> [参数]");
  log("  start   --instance=<名> --account=<账号id> --cdp=<端口> --port=<runner端口> [--agent=<名>]");
  log("  restart --instance=<名>  # 终止并复用同名实例（死亡自动复用，保留证据目录/DB）");
  log("  status");
  log("  sync    --instance=<名> [--only-passed]  # only-passed: 只同步 cases 全 passed 且 steps/shots 非空的 run");
  log("  stop    --instance=<名>");
  log("  destroy --instance=<名> --yes");
  process.exit(cmd ? 1 : 0);
}
await commands[cmd]();
