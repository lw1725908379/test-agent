import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { PATHS } from "./instance-paths.mjs";

// 归档 reporter：必须在 json/junit 之后（onEnd 顺序按 reporter 列表），否则会归档到上一次的 report。
const archiveReporter = fileURLToPath(new URL("./tools/archive-reporter.mjs", import.meta.url));

// 产物路径走 instance-paths：未设 RN_INSTANCE_HOME 时等价于原相对路径（.reports/*），
// 设置后落到实例目录，避免并发实例互相覆盖 report.json / artifacts。
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.mjs",
  // legacy adapter（动态读取未迁移 case.json）不进默认跑测：裸跑会多带 31 个旧点。
  // 需要跑 legacy 时用：npx playwright test --config=playwright.registry.config.mjs
  testIgnore: ["registry.spec.mjs"],
  fullyParallel: false,
  workers: 1,
  retries: 1, // 仅环境/超时类会真正重跑；业务 FAIL 在 spec 内标记 expected failure
  timeout: 300_000,
  outputDir: PATHS.artifacts,
  globalSetup: "./global-setup.mjs",
  reporter: [
    ["list"],
    ["json", { outputFile: path.join(PATHS.reports, "report.json") }],
    ["junit", { outputFile: path.join(PATHS.reports, "junit.xml") }],
    ["html", { outputFolder: path.join(PATHS.reports, "html"), open: "never" }],
    [archiveReporter],
  ],
  use: {
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    // 录像不走 use.video：本仓库 fixture 是 connectOverCDP 复用常驻 Chrome，
    // Playwright 只为自建 context 录像，外部 context 不录（实测 video:"on" 不产出 webm）；
    // 且 retain-on-failure 对运行时 test.skip() 也会丢弃。
    // 录像由 fixtures.mjs + flows/video-cast.mjs 的 CDP Page.startScreencast 负责，
    // 非 passed 用例写 testInfo.outputPath('video.webm') → runner 收进 run/shots → COS。
  },
});
