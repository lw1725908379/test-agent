import { test } from "./fixtures.mjs";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");
// 已迁移到 test/specs 的用例：按 spec 文件名自动识别，后续迁移无需改这里
const SPECS_DIR = path.join(import.meta.dirname, "specs");
const MIGRATED = new Set(
  (fs.existsSync(SPECS_DIR) ? fs.readdirSync(SPECS_DIR) : [])
    .map((f) => f.match(/^(ROW-[A-Za-z0-9-]+)\.spec\.mjs$/)?.[1])
    .filter(Boolean)
);
const packs = fs
  .readdirSync(path.join(ROOT, "case-packs"))
  .filter((d) => /^red_name_rows-/.test(d))
  .sort();

for (const pack of packs) {
  const casePath = path.join(ROOT, "case-packs", pack, "case.json");
  if (!fs.existsSync(casePath)) continue;
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(casePath, "utf8"));
  } catch {
    continue;
  }
  for (const point of meta.points || []) {
    if (!point.implementation) continue;
    if (MIGRATED.has(point.id)) continue;
    const implPath = path.join(ROOT, "case-packs", pack, point.implementation);
    if (!fs.existsSync(implPath)) continue;
    test(`${point.id} ${point.testPoint ?? point.desc ?? ""}`, async ({ game }, testInfo) => {
      test.setTimeout((point.timeoutSec || 300) * 1000);
      const packDir = path.join(ROOT, "case-packs", pack);
      const summaryPath = path.join(packDir, "points", point.id, "evidence", "summary.json");
      const impl = await import(pathToFileURL(implPath).href);
      const exitBefore = process.exitCode;
      const returned = await impl.run({ packDir, point, meta });
      process.exitCode = exitBefore;
      // impl.run 多数不返回值（结果写 evidence/summary.json），统一从文件读本次结果
      let result = returned && typeof returned === "object" ? returned : null;
      if (!result) {
        try {
          result = JSON.parse(fs.readFileSync(summaryPath, "utf8"));
        } catch {
          result = null;
        }
      }
      const reason = String(result?.reason || "");
      const status = result?.ok ? "pass" : reason.startsWith("data-precondition") ? "skip" : "fail";
      testInfo.annotations.push({ type: "case-result", description: `${status}${reason ? ": " + reason : ""}` });
      if (fs.existsSync(summaryPath)) {
        await testInfo.attach("summary.json", { path: summaryPath, contentType: "application/json" }).catch(() => {});
      }
      if (status === "pass") return;
      if (status === "skip") {
        test.skip(); // body 内无参：Playwright 记 skipped
        return;
      }
      throw new Error(reason || "case failed");
    });
  }
}
