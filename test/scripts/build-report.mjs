#!/usr/bin/env node
/**
 * build-report：把一次批量跑测（run-all-groups 产出）整理成可交付报告。
 *
 * 输入（recording/reports/）：
 *   <batch>-summary.json       编排汇总（组、状态、逐条 rows）
 *   <batch>-<group>.json       Playwright JSON report（逐条断言/附件）
 *   <batch>-<group>.log        原始输出
 *   <batch>-preflight.log      前置日志
 * 输出（recording/reports/<batch>-bundle/）：
 *   report.md / report.html    人读报告（HTML 自包含，无外部依赖）
 *   summary.json / 组报告 / 日志
 *   evidence/                  失败项的错误上下文与截图（不含 trace.zip）
 *   <batch>-bundle.zip         以上全部
 *
 * 用法：node scripts/build-report.mjs --batch=full-2 [--notes=path/to/notes.json]
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEST_DIR = path.resolve(HERE, "..");
const REPO = path.resolve(TEST_DIR, "..");
const REPORTS = path.join(REPO, "recording", "reports");

const argOf = (name, def) => {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return def;
  const eq = hit.indexOf("=");
  return eq < 0 ? true : hit.slice(eq + 1);
};
const BATCH = String(argOf("batch", ""));
const NOTES_FILE = String(argOf("notes", ""));
const EXTRA = String(argOf("extra", "")).split(",").map((x) => x.trim()).filter(Boolean);
if (!BATCH) { console.log(JSON.stringify({ ok: false, reason: "need --batch=<id>" })); process.exit(1); }

const summaryPath = path.join(REPORTS, `${BATCH}-summary.json`);
if (!fs.existsSync(summaryPath)) { console.log(JSON.stringify({ ok: false, reason: `missing ${summaryPath}` })); process.exit(1); }
const summary = JSON.parse(fs.readFileSync(summaryPath, "utf8"));
const notes = NOTES_FILE && fs.existsSync(NOTES_FILE) ? JSON.parse(fs.readFileSync(NOTES_FILE, "utf8")) : {};

const OUT = path.join(REPORTS, `${BATCH}-bundle`);
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, "evidence"), { recursive: true });

/* ---------- 工具 ---------- */
const pad = (s, n) => String(s).padEnd(n);
const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : "-");
const secs = (ms) => `${(ms / 1000).toFixed(1)}s`;

function classify(row) {
  if (row.status === "passed") return "passed";
  const text = `${row.error ?? ""} ${row.skipReason ?? ""}`;
  if (row.status === "skipped") {
    if (/already-complete/i.test(text)) return "skipped-already";
    if (/data-precondition/i.test(text)) return "skipped-data";
    return "skipped-other";
  }
  if (/\[environment\]/i.test(text)) return "failed-env";
  if (/\[product\]/i.test(text)) return "failed-product";
  if (/\[flow\]/i.test(text)) return "failed-flow";
  if (/\[data\]/i.test(text)) return "failed-data";
  return "failed-unknown";
}

function readGroupReport(file) {
  try {
    const report = JSON.parse(fs.readFileSync(file, "utf8"));
    const out = [];
    const walk = (node, filePath = null) => {
      const f = node.file ?? filePath;
      for (const s of node.suites ?? []) walk(s, f);
      for (const sp of node.specs ?? []) out.push({ sp, file: f });
    };
    walk(report);
    return out.map(({ sp, file }) => {
      const results = (sp.tests ?? []).flatMap((t) => t.results ?? []);
      const last = results.at(-1) ?? {};
      const anns = (sp.tests ?? []).flatMap((t) => t.annotations ?? []);
      const id = (String(file ?? "").match(/(ROW-[A-Za-z0-9-]+)\.spec\.mjs/) ?? String(sp.title ?? "").match(/^(ROW-[A-Za-z0-9-]+)/) ?? [])[1] ?? sp.title;
      return {
        id,
        title: String(sp.title ?? ""),
        status: last.status ?? (sp.ok ? "passed" : "unknown"),
        ms: last.duration ?? 0,
        skipReason: anns.filter((a) => a.type === "skip").map((a) => String(a.description ?? "")).join(" | "),
        error: String(last.error?.message ?? "").split("\n").slice(0, 2).join(" / ").slice(0, 240),
        attachments: [
          ...(last.attachments ?? []).map((a) => a.path).filter(Boolean),
          String(last.error?.location?.file ?? ""),
        ].filter(Boolean),
      };
    });
  } catch {
    return [];
  }
}

/* ---------- 收集 ---------- */
const rows = [];
for (const g of summary.groups ?? []) {
  const f = path.join(REPORTS, `${BATCH}-${g.name}.json`);
  const parsed = fs.existsSync(f) ? readGroupReport(f) : [];
  if (parsed.length) {
    for (const r of parsed) rows.push({ ...r, group: g.name, scene: g.scene?.locId ?? "any" });
  } else {
    for (const r of summary.rows ?? []) {
      if (r.group !== g.name) continue;
      rows.push({ ...r, scene: g.scene?.locId ?? "any", skipReason: "", attachments: [] });
    }
  }
}
for (const r of rows) r.kind = classify(r);

const totals = {
  total: rows.length,
  passed: rows.filter((r) => r.kind === "passed").length,
  skipped: rows.filter((r) => r.kind.startsWith("skipped")).length,
  failed: rows.filter((r) => r.kind.startsWith("failed")).length,
};
totals.effective = totals.total - rows.filter((r) => r.kind === "skipped-data" || r.kind === "skipped-already").length;
totals.passRate = totals.effective ? totals.passed / totals.effective : 0;

const byGroup = (summary.groups ?? []).map((g) => {
  const rs = rows.filter((r) => r.group === g.name);
  return {
    name: g.name,
    scene: g.scene?.locId ?? "any",
    sceneSwitch: g.sceneSwitch ? `exit=${g.sceneSwitch.status}` : "-",
    total: rs.length,
    passed: rs.filter((r) => r.kind === "passed").length,
    skipped: rs.filter((r) => r.kind.startsWith("skipped")).length,
    failed: rs.filter((r) => r.kind.startsWith("failed")).length,
    ms: rs.reduce((a, r) => a + (r.ms ?? 0), 0),
  };
});

/* ---------- 拷贝证据（失败/异常项） ---------- */
const evidence = [];
for (const r of rows) {
  if (!r.kind.startsWith("failed")) continue; // 证据只收失败项，skip 不算缺陷
  const dir = path.join(TEST_DIR, ".reports", "artifacts");
  if (!fs.existsSync(dir)) continue;
  // 按 spec id 找 artifacts 目录（命名形如 specs-ROW-047-...）
  const hit = fs.readdirSync(dir).find((d) => d.includes(r.id));
  if (!hit) continue;
  const srcDir = path.join(dir, hit);
  const dstDir = path.join(OUT, "evidence", `${r.id}-${r.kind}`);
  fs.mkdirSync(dstDir, { recursive: true });
  for (const name of fs.readdirSync(srcDir)) {
    if (/trace\.zip$/i.test(name)) continue;
    const s = path.join(srcDir, name);
    if (!fs.statSync(s).isFile()) continue;
    fs.copyFileSync(s, path.join(dstDir, name));
  }
  evidence.push({ id: r.id, kind: r.kind, dir: path.relative(OUT, dstDir).replace(/\\/g, "/"), files: fs.readdirSync(dstDir) });
}

/* ---------- 额外批次（debug 轮） ---------- */
const extras = [];
for (const b of EXTRA) {
  const sp = path.join(REPORTS, `${b}-summary.json`);
  if (!fs.existsSync(sp)) { extras.push({ batch: b, rows: [], groups: [], missing: true }); continue; }
  const sum = JSON.parse(fs.readFileSync(sp, "utf8"));
  const rs = [];
  for (const g of sum.groups ?? []) {
    const gf = path.join(REPORTS, `${b}-${g.name}.json`);
    const parsed = fs.existsSync(gf) ? readGroupReport(gf) : [];
    for (const r of parsed) rs.push({ ...r, group: g.name, scene: g.scene?.locId ?? "any" });
  }
  for (const r of rs) r.kind = classify(r);
  // 调试轮失败项也收证据（便于直接看截图/错误上下文）
  for (const r of rs) {
    if (!r.kind.startsWith("failed")) continue;
    const artDir = path.join(TEST_DIR, ".reports", "artifacts");
    if (!fs.existsSync(artDir)) continue;
    const hit = fs.readdirSync(artDir).find((d) => d.includes(r.id));
    if (!hit) continue;
    const srcDir = path.join(artDir, hit);
    const dstDir = path.join(OUT, "evidence", `${b}-${r.id}-${r.kind}`);
    fs.mkdirSync(dstDir, { recursive: true });
    for (const name of fs.readdirSync(srcDir)) {
      if (/trace\.zip$/i.test(name)) continue;
      const sp2 = path.join(srcDir, name);
      if (!fs.statSync(sp2).isFile()) continue;
      fs.copyFileSync(sp2, path.join(dstDir, name));
    }
    evidence.push({ id: r.id, kind: `${r.kind}(${b})`, dir: path.relative(OUT, dstDir).replace(/\\/g, "/"), files: fs.readdirSync(dstDir) });
  }
  extras.push({ batch: b, debug: Boolean(sum.debug), rows: rs, groups: sum.groups ?? [], missing: false });
}

/* ---------- Markdown ---------- */
const md = [];
md.push(`# RED NAME 全量跑测报告 · ${BATCH}`, "");
md.push(`- 生成时间：${new Date().toISOString()}`);
md.push(`- 环境：CDP 9380 · 单角色串行 · workers=1 · fullyParallel=false`);
md.push(`- 分组：${byGroup.map((g) => `${g.name}(${g.scene})`).join(" / ")}`);
md.push(`- 调试模式：${summary.debug ? "RN_DEBUG=1" : "否"}`, "");
md.push("## 1. 总览", "", "| 指标 | 数值 |", "|---|---|");
md.push(`| 用例总数（test） | ${totals.total} |`);
md.push(`| passed | ${totals.passed} |`);
md.push(`| skipped | ${totals.skipped} |`);
md.push(`| failed | ${totals.failed} |`);
md.push(`| 有效用例（剔除 data-precondition） | ${totals.effective} |`);
md.push(`| 有效通过率 | ${pct(totals.passed, totals.effective)} |`, "");
md.push("## 2. 分组结果", "", "| 组 | 场景 | 切场景 | total | passed | skipped | failed | 用时 |", "|---|---|---|---|---|---|---|---|");
for (const g of byGroup) md.push(`| ${g.name} | ${g.scene} | ${g.sceneSwitch} | ${g.total} | ${g.passed} | ${g.skipped} | ${g.failed} | ${secs(g.ms)} |`);
md.push("", "## 3. 逐条结果", "", "| 组 | spec | 状态 | 用时 | 原因 / 错误 |", "|---|---|---|---|---|");
for (const r of rows) {
  const detail = r.kind === "passed" ? "" : (r.skipReason || r.error).replace(/\|/g, "/").slice(0, 160);
  md.push(`| ${r.group} | ${r.id} | ${r.kind} | ${secs(r.ms)} | ${detail} |`);
}
md.push("", "## 4. 归因", "");
const groupsOfKind = {};
for (const r of rows) (groupsOfKind[r.kind] ??= []).push(r);
for (const [kind, list] of Object.entries(groupsOfKind)) {
  if (kind === "passed") continue;
  md.push(`### ${kind}（${list.length}）`, "");
  for (const r of list) md.push(`- \`${r.id}\` ${r.skipReason || r.error}`);
  md.push("");
}
if (evidence.length) {
  md.push("## 5. 证据", "", "| spec | kind | 目录 | 文件 |", "|---|---|---|---|");
  for (const e of evidence) md.push(`| ${e.id} | ${e.kind} | \`${e.dir}\` | ${e.files.join(", ")} |`);
  md.push("");
}
if (notes.items?.length) {
  md.push("## 6. 优化项与结论", "");
  for (const n of notes.items) md.push(`- **${n.title}**（${n.type}）：${n.detail}`);
  md.push("");
}
if (notes.conclusion) md.push("## 7. 结论", "", notes.conclusion, "");
for (const ex of extras) {
  md.push("", `## 附：调试轮 ${ex.batch}（RN_DEBUG=1）`, "");
  if (ex.missing) { md.push("（缺少 summary，未纳入）", ""); continue; }
  md.push("| 组 | spec | 状态 | 用时 | 原因 / 错误 |", "|---|---|---|---|---|");
  for (const r of ex.rows) md.push(`| ${r.group} | ${r.id} | ${r.kind} | ${secs(r.ms)} | ${(r.kind === "passed" ? "" : (r.skipReason || r.error)).replace(/\|/g, "/").slice(0, 140)} |`);
  const p = ex.rows.filter((r) => r.kind === "passed").length;
  md.push("", `调试轮合计：${ex.rows.length} 条（passed ${p} / skipped ${ex.rows.filter((r) => r.kind.startsWith("skipped")).length} / failed ${ex.rows.filter((r) => r.kind.startsWith("failed")).length}）`, "");
}
fs.writeFileSync(path.join(OUT, "report.md"), md.join("\n"));

/* ---------- HTML ---------- */
const chip = (kind) => {
  const map = {
    passed: ["#0f7b3f", "#e6f4ec", "PASS"],
    "skipped-data": ["#8a6d1f", "#fdf3d8", "SKIP·数据前置"],
    "skipped-already": ["#5b6470", "#eef1f5", "SKIP·已完成"],
    "skipped-other": ["#5b6470", "#eef1f5", "SKIP"],
    "failed-env": ["#8a3b12", "#fdece2", "FAIL·env"],
    "failed-product": ["#a11b1b", "#fdeaea", "FAIL·product"],
    "failed-flow": ["#a11b1b", "#fdeaea", "FAIL·flow"],
    "failed-data": ["#a11b1b", "#fdeaea", "FAIL·data"],
    "failed-unknown": ["#a11b1b", "#fdeaea", "FAIL"],
  };
  const [fg, bg, label] = map[kind] ?? ["#333", "#eee", kind];
  return `<span class="chip" style="color:${fg};background:${bg}">${label}</span>`;
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>RED NAME 跑测报告 ${esc(BATCH)}</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#1c2530;--muted:#6b7684;--line:#e3e7ec;--accent:#0b5fff}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.55 -apple-system,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif}
.wrap{max-width:1180px;margin:0 auto;padding:28px 20px 60px}
h1{font-size:22px;margin:0 0 6px}
.meta{color:var(--muted);font-size:12.5px;margin-bottom:18px}
.cards{display:grid;grid-template-columns:repeat(6,1fr);gap:10px;margin:14px 0 22px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 14px}
.card b{display:block;font-size:22px;line-height:1.2}
.card span{color:var(--muted);font-size:12px}
h2{font-size:15px;margin:26px 0 10px}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:10px;overflow:hidden}
th,td{padding:8px 10px;text-align:left;border-bottom:1px solid var(--line);vertical-align:top;font-size:12.5px}
th{background:#f0f2f5;color:#39424f;font-weight:600;white-space:nowrap}
tr:last-child td{border-bottom:0}
.chip{display:inline-block;padding:1px 7px;border-radius:999px;font-size:11.5px;font-weight:600;white-space:nowrap}
code{background:#f0f2f5;padding:1px 5px;border-radius:4px;font-size:12px}
.note{background:var(--card);border:1px solid var(--line);border-left:3px solid var(--accent);border-radius:8px;padding:10px 14px;margin:8px 0}
ul{margin:6px 0 0 18px;padding:0}
li{margin:3px 0}
.small{color:var(--muted);font-size:12px}
</style></head><body><div class="wrap">
<h1>RED NAME 全量跑测报告</h1>
<div class="meta">批次 <code>${esc(BATCH)}</code> · 生成 ${esc(new Date().toISOString())} · CDP 9380 · 单角色串行 · workers=1${summary.debug ? " · <b>RN_DEBUG=1</b>" : ""}</div>
<div class="cards">
  <div class="card"><b>${totals.total}</b><span>用例总数</span></div>
  <div class="card"><b style="color:#0f7b3f">${totals.passed}</b><span>passed</span></div>
  <div class="card"><b style="color:#8a6d1f">${totals.skipped}</b><span>skipped</span></div>
  <div class="card"><b style="color:#a11b1b">${totals.failed}</b><span>failed</span></div>
  <div class="card"><b>${pct(totals.passed, totals.effective)}</b><span>有效通过率（剔除数据前置）</span></div>
  <div class="card"><b>${secs(byGroup.reduce((a, g) => a + g.ms, 0))}</b><span>用例耗时合计</span></div>
</div>
<h2>分组结果</h2>
<table><thead><tr><th>组</th><th>场景</th><th>切场景</th><th>total</th><th>passed</th><th>skipped</th><th>failed</th><th>用时</th></tr></thead><tbody>
${byGroup.map((g) => `<tr><td><b>${esc(g.name)}</b></td><td>${esc(g.scene)}</td><td>${esc(g.sceneSwitch)}</td><td>${g.total}</td><td>${g.passed}</td><td>${g.skipped}</td><td>${g.failed}</td><td>${secs(g.ms)}</td></tr>`).join("\n")}
</tbody></table>
<h2>逐条结果</h2>
<table><thead><tr><th style="width:52px">组</th><th style="width:96px">spec</th><th style="width:130px">状态</th><th style="width:70px">用时</th><th>原因 / 错误</th></tr></thead><tbody>
${rows.map((r) => `<tr><td>${esc(r.group)}</td><td><code>${esc(r.id)}</code></td><td>${chip(r.kind)}</td><td>${secs(r.ms)}</td><td>${esc((r.kind === "passed" ? "" : (r.skipReason || r.error)).slice(0, 220))}</td></tr>`).join("\n")}
</tbody></table>
${Object.entries(groupsOfKind).filter(([k]) => k !== "passed").map(([kind, list]) => `
<h2>${esc(kind)}（${list.length}）</h2>
<table><thead><tr><th style="width:96px">spec</th><th>说明</th></tr></thead><tbody>
${list.map((r) => `<tr><td><code>${esc(r.id)}</code></td><td>${esc(r.skipReason || r.error)}</td></tr>`).join("\n")}
</tbody></table>`).join("\n")}
${evidence.length ? `<h2>证据（失败/异常项）</h2><table><thead><tr><th style="width:96px">spec</th><th style="width:170px">类别</th><th>目录 / 文件</th></tr></thead><tbody>
${evidence.map((e) => `<tr><td><code>${esc(e.id)}</code></td><td>${esc(e.kind)}</td><td><code>${esc(e.dir)}</code><br><span class="small">${esc(e.files.join(", "))}</span></td></tr>`).join("\n")}
</tbody></table>` : ""}
${notes.items?.length ? `<h2>优化项与结论</h2>${notes.items.map((n) => `<div class="note"><b>${esc(n.title)}</b> <span class="small">（${esc(n.type)}）</span><br>${esc(n.detail)}</div>`).join("\n")}` : ""}
${notes.conclusion ? `<h2>结论</h2><div class="note">${esc(notes.conclusion)}</div>` : ""}
${extras.map((ex) => `<h2>附录：调试轮 ${esc(ex.batch)}（RN_DEBUG=1）</h2>${ex.missing ? "<p>缺少 summary，未纳入。</p>" : `<table><thead><tr><th style="width:96px">spec</th><th style="width:70px">组</th><th style="width:130px">状态</th><th style="width:70px">用时</th><th>原因 / 错误</th></tr></thead><tbody>${ex.rows.map((r) => `<tr><td><code>${esc(r.id)}</code></td><td>${esc(r.group)}</td><td>${chip(r.kind)}</td><td>${secs(r.ms)}</td><td>${esc((r.kind === "passed" ? "" : (r.skipReason || r.error)).slice(0, 220))}</td></tr>`).join("\n")}</tbody></table>`}`).join("\n")}
</div></body></html>`;
fs.writeFileSync(path.join(OUT, "report.html"), html);

/* ---------- 拷贝原始数据 ---------- */
const copied = [];
for (const name of fs.readdirSync(REPORTS)) {
  if (!name.startsWith(`${BATCH}-`)) continue;
  if (name.includes("-bundle")) continue;
  if (!/\.(json|log|md|xml)$/.test(name)) continue;
  fs.copyFileSync(path.join(REPORTS, name), path.join(OUT, name));
  copied.push(name);
}
fs.copyFileSync(path.join(OUT, "report.md"), path.join(OUT, "README.md"));

/* ---------- 打包 ---------- */
const zipPath = path.join(REPORTS, `${BATCH}-bundle.zip`);
fs.rmSync(zipPath, { force: true });
let zipOk = false;
try {
  execFileSync("powershell.exe", ["-NoProfile", "-Command", `Compress-Archive -Path '${OUT}\\*' -DestinationPath '${zipPath}' -Force`], { stdio: "ignore", timeout: 120_000 });
  zipOk = fs.existsSync(zipPath);
} catch (e) {
  zipOk = false;
}

console.log(JSON.stringify({
  ok: zipOk,
  batch: BATCH,
  totals,
  groups: byGroup,
  bundle: path.relative(REPO, OUT),
  zip: zipOk ? path.relative(REPO, zipPath) : null,
  files: copied.length,
  evidence: evidence.length,
  extras: extras.map((e) => ({ batch: e.batch, total: e.rows.length, passed: e.rows.filter((r) => r.kind === "passed").length })),
}, null, 2));
