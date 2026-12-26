#!/usr/bin/env node
/**
 * run-all-groups：全量跑测编排（场景分组 + 顺序 + 报告归档）。
 *
 * 设计要点（对应「二次评审」修正项）：
 * 1. **preflight 只跑一次**：分组会多次 invocation，而 globalSetup → preflight-session 每次都会
 *    auth-reset（.env.local 设了 RN_COOKIE）+ spawn 一个 rn-watchdog；所以 preflight 在这里跑一次，
 *    分组跑用 playwright.groups.config.mjs（不含 globalSetup）。
 * 2. **组顺序 B → A → C**：B 组（motel，019–048）不调用身份 flow，必须在 A 组把角色变成红名之前跑；
 *    032 冲线离开 motel，所以放 B 组最后；C 组多为 expected-skip（012 系列要求红名号）。
 * 3. **组内顺序按依赖**，不靠字母序（见 GROUPS 注释）。
 * 4. 每组设 RN_RUN_ID=<batch>-<group>，report.json 归档到 recording/reports/。
 *
 * 用法：
 *   node scripts/run-all-groups.mjs --verify        # 只校验 grep 命中数（不跑测试）
 *   node scripts/run-all-groups.mjs --dry           # 打印计划
 *   node scripts/run-all-groups.mjs                 # 全量（B→A→C）
 *   node scripts/run-all-groups.mjs --only=B,A      # 指定组
 *   node scripts/run-all-groups.mjs --skip-preflight
 *
 * 退出码：0=全通过；1=有 failed；2=环境/编排错误（场景未就绪、CLI 失败等）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { GROUP_SCENES, sceneForIds } from "../flows/spec-scene.mjs";
import { PATHS } from "../instance-paths.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEST_DIR = path.resolve(HERE, "..");
const REPO = path.resolve(TEST_DIR, "..");
const CLI = path.join(TEST_DIR, "node_modules", "@playwright", "test", "cli.js");

const argOf = (name, def) => {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return def;
  const eq = hit.indexOf("=");
  return eq < 0 ? true : hit.slice(eq + 1);
};

const DRY = argOf("dry", false) === true;
const PLAN = argOf("plan", false) === true || DRY;
const STRICT = argOf("strict", false) === true;
const VERIFY = argOf("verify", false) === true;
const SKIP_PREFLIGHT = argOf("skip-preflight", false) === true;
const ONLY = String(argOf("only", "")).split(",").map((s) => s.trim()).filter(Boolean);
const DEBUG = argOf("debug", false) === true;
const IDS = String(argOf("ids", "")).split(",").map((s) => s.trim()).filter(Boolean);
const SCENE_ARG = argOf("scene", null); // 形如 motel（也接受 motel:火烈鸟礁，冒号后忽略）；空串=不切场景
const BATCH = String(argOf("batch", process.env.RN_BATCH || new Date().toISOString().replace(/[:.]/g, "-")));
const REPORT_DIR = PATHS.recordingReports;
fs.mkdirSync(REPORT_DIR, { recursive: true });

/**
 * 组内顺序 = 依赖顺序（不是字母序）：
 *  P(prison)：012→013→014→012-014 序章，要求红名号「未越狱」档案；014 结束在 motel，接 B 组
 *  B(motel) ：019→020→021→023→024→025→026（莱尼链）→047/048（NPC/容器）→030→031→032（租车→上车→冲线）
 *  A(roam)  ：035/093/096/099（civilian 段）→094（平民→红名过渡）→100/110/114/120/121（criminal 段）
 *  C(roam)  ：040-046 动作 → 050/051 聊天/焦点；civilian 段，必须在 A 的 criminal 段之前
 *  A(roam)  ：最后跑；035/093/096/099（civilian）→094（过渡）→100/110/114/120/121（criminal），避免红名状态污染 C
 *
 * 说明：P1 需要「未越狱」档案；当前编排不自动重置档案，缺前置时按 skip 暴露（后续接 gm.guide.reset）。
 */
const GROUPS = [
  { name: "P", scene: { locId: GROUP_SCENES.P.scene }, ids: GROUP_SCENES.P.ids },
  { name: "B", scene: { locId: GROUP_SCENES.B.scene }, ids: GROUP_SCENES.B.ids },
  { name: "C", scene: { locId: GROUP_SCENES.C.scene }, ids: GROUP_SCENES.C.ids },
  { name: "A", scene: { locId: GROUP_SCENES.A.scene }, ids: GROUP_SCENES.A.ids },
];

const log = (o) => console.log(typeof o === "string" ? o : JSON.stringify(o));

function grepOf(ids) {
  // 长 id 在前，避免 012 吃掉 012-014；后置断言防止前缀误匹配。
  // 不能用 (?=\s|$)：队列新增的 181 个 spec（ROW-167~485）标题形如
  // 「ROW-236｜四把重点枪与射击操作」，id 后跟的是全角竖线｜而不是空格，
  // 旧断言会让这批 spec 全部收集不到（runner 报 `Error: No tests found`，2026-12-16 实测）。
  // 改用「id 后面不能接着 id 字符」的负向断言：既挡住 012 吃掉 012-014 / 01 吃掉 012，
  // 又放行任意分隔符（空格、全角竖线、点号等）。
  const sorted = [...ids].sort((a, b) => b.length - a.length);
  return `ROW-(${sorted.join("|")})(?![0-9A-Za-z-])`;
}

/** 流式执行：子进程输出实时透传到父进程，同时追加到 logFile（便于持续观察）。 */
function runNode(args, env = {}, { logFile = null } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: TEST_DIR,
      env: { ...process.env, RN_AUTH_MODE: "profile", ...(DEBUG ? { RN_DEBUG: "1" } : {}), ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    const logStream = logFile ? fs.createWriteStream(logFile, { flags: "a" }) : null;
    logStream?.on("error", () => undefined);
    child.stdout.on("data", (buf) => {
      const s = buf.toString();
      out += s;
      process.stdout.write(s);
      logStream?.write(s);
    });
    child.stderr.on("data", (buf) => {
      const s = buf.toString();
      err += s;
      process.stderr.write(s);
      logStream?.write(s);
    });
    child.on("error", (e) => {
      logStream?.end();
      resolve({ status: -1, stdout: out, stderr: err + String(e?.message ?? e) });
    });
    child.on("close", (status) => {
      logStream?.end();
      resolve({ status, stdout: out, stderr: err });
    });
  });
}

function walkSpecs(node, file = null, out = []) {
  const f = node.file ?? file;
  for (const s of node.suites ?? []) walkSpecs(s, f, out);
  for (const sp of node.specs ?? []) out.push({ sp, file: f });
  return out;
}

function summarizeReport(file) {
  let report;
  try {
    report = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  const rows = [];
  for (const { sp, file } of walkSpecs(report)) {
    const results = (sp.tests ?? []).flatMap((t) => t.results ?? []);
    const last = results.at(-1) ?? null;
    const id = (String(file ?? "").match(/(ROW-[A-Za-z0-9-]+)\.spec\.mjs/) ?? String(sp.title ?? "").match(/^(ROW-[A-Za-z0-9-]+)/) ?? [])[1] ?? sp.title;
    const annotations = (last?.annotations ?? []).map((a) => String(a?.description ?? a?.type ?? ""));
    const skipReason = annotations.find((d) => /^(data-precondition|already-complete|输入被阻塞|guard)/.test(d)) ?? null;
    rows.push({
      id,
      title: String(sp.title ?? "").slice(0, 60),
      status: last?.status ?? (sp.ok ? "passed" : "unknown"),
      durationMs: last?.duration ?? 0,
      error: String(last?.error?.message ?? "").split("\n")[0].slice(0, 120),
      skipReason,
    });
  }
  return { stats: report.stats ?? {}, rows };
}

function parseScene(raw) {
  if (raw === null || raw === undefined) return null;
  const locId = String(raw).split(":")[0];
  return locId ? { locId } : null;
}

function resolveScenes(ids) {
  const inferred = sceneForIds(ids);
  if (inferred.scene === "mixed") {
    log({ ok: false, reason: `ids 跨多个场景（${inferred.scenes.join(",")}），请显式 --scene=<locId>` });
    process.exit(2);
  }
  return inferred;
}

const selected = IDS.length
  ? (() => {
      const explicit = parseScene(SCENE_ARG);
      const noScene = SCENE_ARG !== null && SCENE_ARG !== undefined && String(SCENE_ARG).trim() === "";
      const inferred = (explicit || noScene) ? null : resolveScenes(IDS);
      const scene = explicit ?? (noScene ? null : (inferred?.scene ? { locId: inferred.scene } : null));
      if (noScene) log(`[groups] selfScene：不预切场景（${IDS.join(",")}）`);
      else if (!scene) log(`[groups] 警告：ids 未登记场景，将不切图（${IDS.join(",")}）`);
      if (inferred?.unknown?.length) log(`[groups] 未登记场景的 id：${inferred.unknown.join(",")}`);
      return [{ name: String(argOf("group-name", "D")), scene, ids: IDS }];
    })()
  : (ONLY.length ? GROUPS.filter((g) => ONLY.includes(g.name)) : GROUPS);
if (!selected.length) {
  log({ ok: false, reason: `--only 无匹配组（可用：${GROUPS.map((g) => g.name).join(",")}）` });
  process.exit(2);
}

if (PLAN) {
  const phases = selected.map((g, i) => ({
    phase: i + 1,
    group: g.name,
    scene: g.scene,
    count: g.ids.length,
    ids: g.ids,
    grep: grepOf(g.ids),
  }));
  log({
    ok: true,
    plan: true,
    batch: BATCH,
    order: phases.map((p) => `${p.group}(${p.scene ? p.scene.locId : "any"})`),
    totals: { groups: phases.length, specs: phases.reduce((n, p) => n + p.count, 0) },
    phases,
    note: "P 组需要「未越狱」档案；缺前置时按 skip 暴露（不自动重置档案）",
  });
  process.exit(0);
}

if (!fs.existsSync(CLI)) {
  log({ ok: false, reason: `找不到 Playwright CLI：${CLI}` });
  process.exit(2);
}

/* ---------- 1) preflight 只跑一次 ---------- */
// 跑前清残留面板（loot/overlay 会挡 preflight 的 unblock 判定）
if (!VERIFY) {
  const cp = await runNode([path.join(TEST_DIR, "scripts", "close-panels.mjs")], { RN_RUN_ID: BATCH }, { logFile: path.join(REPORT_DIR, `${BATCH}-preflight.log`) });
  log(`[preflight] close-panels exit=${cp.status} ${String(cp.stdout || "").trim().split("\n").filter(Boolean).at(-1) ?? ""}`);
}

if (!SKIP_PREFLIGHT && !VERIFY) {
  log(`[preflight] 一次性前置（RN_AUTH_MODE=profile，RN_RUN_ID=${BATCH}）`);
  const r = await runNode([path.join(TEST_DIR, "run-global-setup.mjs")], { RN_RUN_ID: BATCH, RN_AUTH_MODE: "profile" }, { logFile: path.join(REPORT_DIR, `${BATCH}-preflight.log`) });
  const tail = String(r.stdout || "").trim().split("\n").filter(Boolean).at(-1) ?? "";
  if (r.status !== 0) {
    log({ ok: false, stage: "preflight", status: r.status, tail, err: String(r.stderr || "").slice(-300) });
    process.exit(2);
  }
  log(`[preflight] OK ${tail}`);
}

/* ---------- 2) --verify：只列表，不执行；校验「三组覆盖全部 test 且不重不漏」 ---------- */
if (VERIFY) {
  const listOf = async (grep) => {
    const args = [CLI, "test", "--list", "--config=playwright.groups.config.mjs"];
    if (grep) args.push(`--grep=${grep}`);
    const r = await runNode(args, { RN_RUN_ID: `${BATCH}-list` });
    const text = `${r.stdout || ""}\n${r.stderr || ""}`;
    const total = (text.match(/Total:\s*(\d+)\s*tests?/i) ?? [])[1] ?? null;
    // 列表行形如：  specs\ROW-019.spec.mjs:60:3 › ROW-019 标题 › 用例标题
    const titles = text
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.includes("›") && /ROW-[A-Za-z0-9-]+/.test(l));
    return { status: r.status, total: total === null ? null : Number(total), titles, rawTail: text.trim().split("\n").filter(Boolean).slice(-2).join(" | ") };
  };

  const all = await listOf(null);
  const out = [];
  const seen = new Map();
  for (const g of selected) {
    const r = await listOf(grepOf(g.ids));
    for (const t of r.titles) {
      const key = t;
      seen.set(key, (seen.get(key) ?? []).concat(g.name));
    }
    out.push({ group: g.name, status: r.status, total: r.total, specs: g.ids.length, sample: r.titles.slice(0, 3) });
  }
  const duplicated = [...seen.entries()].filter(([, gs]) => gs.length > 1).map(([t, gs]) => ({ title: t, groups: gs }));
  const covered = seen.size;
  const missing = all.titles.filter((t) => !seen.has(t));

  const ok = out.every((o) => o.status === 0) && covered === all.total && duplicated.length === 0 && missing.length === 0;
  log({
    ok,
    batch: BATCH,
    allTests: all.total,
    coveredTests: covered,
    groups: out,
    duplicated: duplicated.slice(0, 6),
    missing: missing.slice(0, 6),
  });
  process.exit(ok ? 0 : 2);
}

/* ---------- 3) 逐组跑 ---------- */
fs.mkdirSync(REPORT_DIR, { recursive: true });
const groups = [];
for (const g of selected) {
  const startedAt = new Date().toISOString();
  const rec = { name: g.name, scene: g.scene, ids: g.ids, debug: DEBUG, startedAt, sceneSwitch: null, run: null, archived: null };
  log(`[${g.name}] 开始（${g.ids.length} 条）scene=${g.scene ? g.scene.locId : "any"}`);

  // 3.1 切场景（幂等：已在目标则跳过）
  if (g.scene) {
    // 切场景偶发失败（travel.go 导航/就绪超时）→ 重试一次，仍失败才判 env
    let sw = null;
    for (let i = 0; i < 2; i += 1) {
      // --force：即使已在目标场景也重建一次，清掉上一组遗留的运行时掉落/临时交互物
      sw = await runNode([path.join(TEST_DIR, "scripts", "enter-loc.mjs"), g.scene.locId, "--force"], { RN_RUN_ID: `${BATCH}-${g.name}` }, { logFile: path.join(REPORT_DIR, `${BATCH}-${g.name}.log`) });
      if (sw.status === 0) break;
      if (String(sw.stdout || "").includes("novice-realm-empty") || String(sw.stdout || "").includes("红名号序章")) {
        log(`[${g.name}] 账号在红名号序章（realm 空），先完成越狱/入州；不再重试`);
        break;
      }
      log(`[${g.name}] enter-loc 失败（exit=${sw.status}），5s 后重试`);
      await new Promise((r) => setTimeout(r, 5000));
    }
    const tail = String(sw.stdout || "").trim().split("\n").filter(Boolean).at(-1) ?? "";
    rec.sceneSwitch = { status: sw.status, tail };
    log(`[${g.name}] enter-loc exit=${sw.status} ${tail}`);
    if (sw.status !== 0) {
      rec.run = { error: `scene-not-ready(exit=${sw.status})`, status: sw.status };
      groups.push(rec);
      continue;
    }
  }

  // 3.2 跑该组
  const runId = `${BATCH}-${g.name}`;
  const r = await runNode(
    [CLI, "test", "--config=playwright.groups.config.mjs", `--grep=${grepOf(g.ids)}`],
    { RN_RUN_ID: runId, RN_AUTH_MODE: "profile" },
    { logFile: path.join(REPORT_DIR, `${runId}.log`) },
  );
  rec.run = { status: r.status, runId };

  // 3.3 归档该组报告（避免被下一组覆盖）
  const src = path.join(PATHS.reports, "report.json");
  const dst = path.join(REPORT_DIR, `${runId}.json`);
  try {
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, dst);
      rec.archived = path.relative(REPO, dst);
      const sum = summarizeReport(dst);
      rec.summary = sum ? { stats: sum.stats, rows: sum.rows } : null;
    }
  } catch (e) {
    rec.archiveError = String(e?.message ?? e).slice(0, 200);
  }
  rec.finishedAt = new Date().toISOString();
  const rows = rec.summary?.rows ?? [];
  log(`[${g.name}] 结束 exit=${r.status} 共 ${rows.length} 条：passed=${rows.filter((x) => x.status === "passed").length} skipped=${rows.filter((x) => x.status === "skipped").length} failed=${rows.filter((x) => !["passed", "skipped"].includes(x.status)).length}`);
  groups.push(rec);
}

/* ---------- 4) 汇总 ---------- */
const all = [];
for (const g of groups) for (const r of g.summary?.rows ?? []) all.push({ ...r, group: g.name });

const byStatus = (s) => all.filter((r) => r.status === s).length;
const failed = all.filter((r) => !["passed", "skipped"].includes(r.status));
const skipped = all.filter((r) => r.status === "skipped");
const skips = skipped.map((r) => ({ group: r.group, id: r.id, reason: r.skipReason ?? "unknown" }));

const summary = {
  batch: BATCH,
  debug: DEBUG,
  strict: STRICT,
  finishedAt: new Date().toISOString(),
  groups: groups.map((g) => ({
    name: g.name,
    scene: g.scene,
    sceneSwitch: g.sceneSwitch,
    runStatus: g.run?.status ?? null,
    error: g.run?.error ?? null,
    archived: g.archived ?? null,
    counts: g.summary?.rows
      ? {
          total: g.summary.rows.length,
          passed: g.summary.rows.filter((r) => r.status === "passed").length,
          skipped: g.summary.rows.filter((r) => r.status === "skipped").length,
          failed: g.summary.rows.filter((r) => !["passed", "skipped"].includes(r.status)).length,
        }
      : null,
  })),
  totals: { specs: all.length, passed: byStatus("passed"), skipped: byStatus("skipped"), failed: failed.length },
  skips,
  rows: all.sort((a, b) => (a.group === b.group ? a.id.localeCompare(b.id) : a.group.localeCompare(b.group))),
};

const outFile = path.join(REPORT_DIR, `${BATCH}-summary.json`);
fs.writeFileSync(outFile, JSON.stringify(summary, null, 2));

const md = [`# 全量跑测 ${BATCH}`, "", `| 组 | 场景 | 切场景 | total | passed | skipped | failed |`, `|---|---|---|---|---|---|---|`];
for (const g of summary.groups) {
  md.push(`| ${g.name} | ${g.scene ? g.scene.locId : "any"} | ${g.sceneSwitch ? `exit=${g.sceneSwitch.status}` : "-"} | ${g.counts?.total ?? 0} | ${g.counts?.passed ?? 0} | ${g.counts?.skipped ?? 0} | ${g.counts?.failed ?? 0} |`);
}
md.push("", `合计：${summary.totals.specs} 条（passed ${summary.totals.passed} / skipped ${summary.totals.skipped} / failed ${summary.totals.failed}）`);
if (skips.length) {
  md.push("", "| 组 | spec | skip 原因 |", "|---|---|---|");
  for (const s of skips) md.push(`| ${s.group} | ${s.id} | ${String(s.reason).replace(/\|/g, "/")} |`);
}
md.push("", "| 组 | spec | status | ms | error |", "|---|---|---|---|---|");
for (const r of summary.rows) md.push(`| ${r.group} | ${r.id} | ${r.status} | ${r.durationMs} | ${String(r.error || "").replace(/\|/g, "/")} |`);
const mdFile = path.join(REPORT_DIR, `${BATCH}-summary.md`);
fs.writeFileSync(mdFile, md.join("\n"));

const ok = failed.length === 0 && (!STRICT || skipped.length === 0);
log({ ok, strict: STRICT, batch: BATCH, totals: summary.totals, skips, summary: path.relative(REPO, outFile), markdown: path.relative(REPO, mdFile), groups: summary.groups });
if (groups.some((g) => g.sceneSwitch && g.sceneSwitch.status !== 0)) process.exit(2);
process.exit(failed.length ? 1 : (STRICT && skipped.length ? 1 : 0));
