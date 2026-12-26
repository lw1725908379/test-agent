import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describeEnv, loadEnv } from "./env.mjs";
import { PATHS } from "./instance-paths.mjs";

export default async function globalSetup() {
  const root = path.resolve(import.meta.dirname, "..");
  const env = loadEnv();
  const runId = process.env.RN_RUN_ID || new Date().toISOString().replace(/[:.]/g, "-");
  const reports = PATHS.reports;
  fs.mkdirSync(reports, { recursive: true });
  // 脱敏配置留档（不含密码/cookie 值），并显式打印每个键的来源
  const desc = { runId, ...describeEnv(env) };
  fs.writeFileSync(path.join(reports, "env.json"), JSON.stringify(desc, null, 2));
  console.log("[env] " + JSON.stringify(desc));

  const script = path.join(root, "case-packs", "red_name_rows_000", "scripts", "RN-ROW-000_preflight.mjs");
  execFileSync(process.execPath, [script], {
    cwd: root,
    stdio: "inherit",
    timeout: 300_000,
    env: {
      ...process.env,
      RN_PORT: String(env.port),
      RN_PROFILE: env.RN_PROFILE,
      RN_BASE_URL: env.RN_BASE_URL,
      RN_AUTH_MODE: env.RN_AUTH_MODE,
      RN_SLOT: env.RN_SLOT,
      RN_COOKIE: env.RN_COOKIE,
      RN_USER: env.RN_USER,
      RN_PASSWORD: env.RN_PASSWORD,
      RN_EVIDENCE: env.RN_EVIDENCE,
      RN_LOGIN_TIMEOUT_MS: env.RN_LOGIN_TIMEOUT_MS,
      RN_LOADING_TIMEOUT_MS: env.RN_LOADING_TIMEOUT_MS,
      RN_INPUT_TIMEOUT_MS: env.RN_INPUT_TIMEOUT_MS,
      RN_INPUT_POLL_MS: env.RN_INPUT_POLL_MS,
      RN_INPUT_POLICY: env.RN_INPUT_POLICY,
      RN_RUN_ID: runId,
      RN_CASE_ID: "ROW-000",
    },
  });
}
