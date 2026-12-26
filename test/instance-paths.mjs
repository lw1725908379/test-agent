/**
 * instance-paths：并发实例的路径隔离。
 *
 * 背景：runner 与测试侧有多处**硬编码共享路径**（runs / lock / tasks.db / .session / .reports /
 * recording/reports 审计与资源台账）。多账号多 agent 并发时，这些文件会互相覆盖：
 *   - `.session/game-session.json` 被覆盖 → worker 拿到别人的 token，直接顶号或跑错号；
 *   - `.reports/report.json` 被覆盖 → 归档与判读串台；
 *   - `recording/reports/resource-consumed.json` 被覆盖 → 一次性资源预算跨账号串味。
 *
 * 约定：设置 `RN_INSTANCE_HOME=<绝对路径>` 后，所有**实例本地**路径落到该目录下；
 * **未设置时逐项回落到现有生产路径**（零行为变化，生产 runner 不受影响）。
 *
 * 只读共享、不隔离的：`test/specs`、`test/flows`、`test/runner/cases.json`（用例目录与脚本本身）。
 * 隔离的是「运行产物与运行态」，不是「被测脚本」。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

const TEST = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(TEST, "..");

const RAW = String(process.env.RN_INSTANCE_HOME || "").trim();

/** 实例根目录；未启用隔离时为 null。 */
export const INSTANCE_HOME = RAW ? path.resolve(RAW) : null;

/** 是否处于隔离实例中。 */
export const IS_INSTANCE = INSTANCE_HOME !== null;

/** 实例本地路径：启用隔离时落到 INSTANCE_HOME 下，否则用生产默认路径。 */
const pick = (fallback, ...segs) => (INSTANCE_HOME ? path.join(INSTANCE_HOME, ...segs) : fallback);

export const PATHS = {
  repo: REPO,
  test: TEST,

  // ── runner 运行态 ──
  runs: pick(path.join(TEST, "runner", "runs"), "runner", "runs"),
  interrupt: pick(path.join(TEST, "runner", "interrupt"), "runner", "interrupt"),
  runnerLock: pick(path.join(TEST, "runner", "runner.lock"), "runner", "runner.lock"),
  runnerDb: pick(path.join(TEST, "runner", "tasks.db"), "runner", "tasks.db"),
  schedules: pick(path.join(TEST, "runner", "schedules.json"), "runner", "schedules.json"),

  // ── 会话（token 载体，必须隔离） ──
  sessionBundle: pick(path.join(TEST, ".session", "game-session.json"), "session", "game-session.json"),

  // ── Playwright 产物 ──
  reports: pick(path.join(TEST, ".reports"), "reports"),
  artifacts: pick(path.join(TEST, ".reports", "artifacts"), "reports", "artifacts"),

  // ── 归档与审计（recording/ 已 gitignore） ──
  recordingReports: pick(path.join(REPO, "recording", "reports"), "recording", "reports"),
};

/** 实例本地审计/台账文件（scene-switch / session / cleanup / ui-actions / resource-consumed）。 */
export const auditFile = (name) => path.join(PATHS.recordingReports, name);
