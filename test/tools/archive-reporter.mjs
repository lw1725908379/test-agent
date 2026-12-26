/**
 * archive-reporter：把每次跑测的 report.json / junit.xml 按 runId 归档，避免被下一次覆盖。
 *
 * 为什么不用 globalTeardown：实测 teardown 早于 `json` reporter 的 onEnd 执行，
 * 归档到的是**上一次**的 report（stats.startTime 对不上）。本 reporter 在 reporter 列表里
 * 排在 json/junit 之后，onEnd 时文件已落盘。
 *
 * 产物（recording/ 已被 gitignore）：
 *   recording/reports/<runId>.json
 *   recording/reports/<runId>.xml
 *   recording/reports/index.jsonl（runId / stats / files）
 */
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../instance-paths.mjs";

const REPO = path.resolve(import.meta.dirname, "../..");

export default class ArchiveReporter {
  onEnd() {
    const reports = PATHS.reports;
    let report = null;
    try { report = JSON.parse(fs.readFileSync(path.join(reports, "report.json"), "utf8")); } catch { return; }
    const stats = report.stats ?? {};
    const total = (stats.expected ?? 0) + (stats.skipped ?? 0) + (stats.unexpected ?? 0);
    if (!total) return; // --list / 空跑不归档（避免用空报告覆盖真实归档）
    const hasResults = (() => {
      let found = 0;
      const walk = (node) => {
        for (const s of node.suites ?? []) walk(s);
        for (const sp of node.specs ?? []) for (const t of sp.tests ?? []) for (const res of t.results ?? []) {
          if (["passed", "failed", "skipped", "timedOut", "interrupted"].includes(res.status)) found += 1;
        }
      };
      walk(report);
      return found > 0;
    })();
    if (!hasResults) return; // --list 只枚举用例，不产生 result
    // 显式 RN_RUN_ID（分组跑时 = <batch>-<group>）优先；否则按 report 起始时间派生，最后才用 env.json。
    const explicit = String(process.env.RN_RUN_ID ?? "").trim();
    let runId = explicit || "unknown";
    const startMs = Date.parse(stats.startTime ?? "");
    if (!explicit && Number.isFinite(startMs)) {
      const derived = new Date(startMs).toISOString().replace(/[:.]/g, "-");
      const envMs = Date.parse(String(runId).replace(/-/g, ":"));
      if (!Number.isFinite(envMs) || Math.abs(envMs - startMs) > 10_000) runId = derived;
    }
    if (!explicit) {
      try {
        const env = JSON.parse(fs.readFileSync(path.join(reports, "env.json"), "utf8"));
        if (env.runId) runId = env.runId;
      } catch { /* ignore */ }
    }
    // stats 已在上方读取；不覆盖「更晚开始」的既有归档（同一 runId 重复 onEnd 时保留最新一次）

    const outDir = PATHS.recordingReports;
    fs.mkdirSync(outDir, { recursive: true });
    const archived = [];
    for (const [srcName, ext] of [["report.json", "json"], ["junit.xml", "xml"]]) {
      const src = path.join(reports, srcName);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(outDir, `${runId}.${ext}`);
      if (ext === "json" && fs.existsSync(dst)) {
        let old = null;
        try { old = JSON.parse(fs.readFileSync(dst, "utf8")).stats?.startTime ?? null; } catch { /* ignore */ }
        if (old && stats.startTime && Date.parse(old) > Date.parse(stats.startTime)) continue; // 既有归档更新 → 不覆盖
      }
      fs.copyFileSync(src, dst);
      archived.push(path.relative(REPO, dst));
    }
    if (!archived.length) return;
    fs.appendFileSync(
      path.join(outDir, "index.jsonl"),
      `${JSON.stringify({ runId, at: new Date().toISOString(), files: archived, stats })}\n`,
    );
    console.log(`[archive] runId=${runId} stats.start=${stats?.startTime ?? "?"} → ${archived.join(", ")}`);
  }
}
