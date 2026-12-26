/** 存量跑测报告聚合：按 spec 文件路径提取 ROW-id，统计首跑/首次通过/最近状态/各状态次数/跳过原因。 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const dir = path.join(ROOT, "recording", "reports");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json") && /^\d{4}-/.test(f)).sort();
const agg = {};

for (const f of files) {
  let r;
  try { r = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch { continue; }
  const runId = f.replace(".json", "");
  const walk = (suites) => {
    for (const s of suites || []) {
      for (const sp of s.specs || []) {
        const file = sp.file || "";
        const m = file.match(/(ROW-[\d-]+)\.spec\.mjs/);
        const id = m ? m[1] : null;
        if (!id) continue;
        for (const t of sp.tests || []) {
          for (const res of t.results || []) {
            const a = agg[id] || (agg[id] = { runs: [] });
            const skip = (res.annotations || []).map((x) => x.description || "").find((d) => /data-precondition/.test(d)) || null;
            const err = (res.error && res.error.message) || null;
            a.runs.push({
              runId,
              status: res.status,
              dur: Math.round((res.duration || 0) / 1000),
              skip: skip ? skip.replace(/^data-precondition:\s*/, "").slice(0, 95) : null,
              err: err ? err.split("\n")[0].slice(0, 75) : null,
            });
          }
        }
      }
      if (s.suites) walk(s.suites);
    }
  };
  walk(r.suites);
}

const cur = fs.readdirSync(path.join(ROOT, "test", "specs"))
  .filter((f) => /^ROW-.*\.spec\.mjs$/.test(f)).map((f) => f.replace(".spec.mjs", "")).sort();

console.log(`报告数=${files.length} | 当前 spec=${cur.length} | 有记录=${cur.filter((id) => agg[id]).length}`);
console.log("ID|runs|首跑|首次通过|最近|P/S/F|最近skip或err");
for (const id of cur) {
  const a = agg[id];
  if (!a) { console.log(`${id}|0|—|—|未跑过|—|—`); continue; }
  const first = a.runs[0];
  const fp = a.runs.find((x) => x.status === "passed");
  const last = a.runs[a.runs.length - 1];
  const c = { passed: 0, skipped: 0, failed: 0 };
  for (const x of a.runs) if (c[x.status] !== undefined) c[x.status] += 1;
  const ts = (x) => (x ? x.runId.slice(11, 19) : "—");
  console.log(`${id}|${a.runs.length}|${first.status}@${ts(first)}|${fp ? ts(fp) : "—"}|${last.status}|${c.passed}/${c.skipped}/${c.failed}|${last.skip || last.err || ""}`);
}
