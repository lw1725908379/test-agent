import fs from "node:fs";
import path from "node:path";

const ENV_FILE = process.env.RN_ENV_FILE
  ? path.resolve(process.env.RN_ENV_FILE)
  : path.join(import.meta.dirname, ".env.local");
const FILE_VALUES = {};
const ENV_VALUES = [];

if (fs.existsSync(ENV_FILE)) {
  for (const line of fs.readFileSync(ENV_FILE, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) FILE_VALUES[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const DEFAULTS = {
  RN_PORT: "9380",
  RN_PROFILE: ".chrome-profiles/RN-SESSION",
  RN_BASE_URL: "https://rn-dev-test.zaohua.top/game",
  RN_AUTH_MODE: "auto",
  RN_SLOT: "",
  RN_COOKIE: "",
  RN_USER: "",
  RN_PASSWORD: "",
  RN_OPENID: "",
  RN_REALM: "",
  RN_EVIDENCE: "",
  RN_FULLSCREEN: "0",
  MODEL_BASE_URL: "http://29.160.160.38:8080",
  RN_LOGIN_TIMEOUT_MS: "90000",
  RN_LOADING_TIMEOUT_MS: "60000",
  RN_INPUT_TIMEOUT_MS: "30000",
  RN_INPUT_POLL_MS: "1000",
  RN_INPUT_POLICY: "skip",
};

for (const key of Object.keys(DEFAULTS)) {
  if (process.env[key] !== undefined) ENV_VALUES.push([key, process.env[key]]);
}

/**
 * 配置优先级：进程环境变量 > .env.local > 默认值；空值视为未配置。
 * 刚 set 的环境变量是显式意图，应覆盖文件；文件作为持久默认。
 * 每个键的生效来源写入 sources，随 env.json / 前置日志暴露。
 */
export function loadEnv(overrides = {}) {
  const env = {};
  const sources = {};
  for (const key of Object.keys(DEFAULTS)) {
    if (process.env[key] !== undefined && process.env[key] !== "") {
      env[key] = process.env[key];
      sources[key] = "env";
    } else if (FILE_VALUES[key] !== undefined && FILE_VALUES[key] !== "") {
      env[key] = FILE_VALUES[key];
      sources[key] = "file";
    } else {
      env[key] = DEFAULTS[key];
      sources[key] = "default";
    }
  }
  for (const [key, value] of Object.entries(overrides)) {
    env[key] = value;
    sources[key] = "override";
  }

  const port = Number(env.RN_PORT);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error("RN_PORT 无效: " + env.RN_PORT);
  let origin;
  try {
    origin = new URL(env.RN_BASE_URL).origin;
  } catch {
    throw new Error("RN_BASE_URL 无效: " + env.RN_BASE_URL);
  }
  const authMode = String(env.RN_AUTH_MODE || "auto").toLowerCase();
  if (!["auto", "profile", "user", "cookie"].includes(authMode)) {
    throw new Error("RN_AUTH_MODE 无效: " + env.RN_AUTH_MODE + "（auto|profile|user|cookie）");
  }
  const authSource = authMode === "profile" || authMode === "user" || authMode === "cookie"
    ? authMode
    : env.RN_COOKIE ? "cookie" : (env.RN_USER && env.RN_PASSWORD ? "user" : "profile");
  return { ...env, port, origin, sources, authMode, authSource };
}

export function describeEnv(env) {
  return {
    RN_PORT: env.port,
    RN_PROFILE: env.RN_PROFILE,
    RN_BASE_URL: env.RN_BASE_URL,
    RN_ORIGIN: env.origin,
    RN_SLOT: env.RN_SLOT || null,
    RN_EVIDENCE: env.RN_EVIDENCE || null,
    RN_FULLSCREEN: env.RN_FULLSCREEN === "1",
    RN_USER: env.RN_USER ? "set" : "empty",
    RN_PASSWORD: env.RN_PASSWORD ? "set" : "empty",
    RN_OPENID: env.RN_OPENID ? "set" : "empty",
    RN_REALM: env.RN_REALM || null,
    RN_COOKIE: env.RN_COOKIE ? "set" : "empty",
    MODEL_BASE_URL: env.MODEL_BASE_URL,
    RN_LOGIN_TIMEOUT_MS: Number(env.RN_LOGIN_TIMEOUT_MS),
    RN_LOADING_TIMEOUT_MS: Number(env.RN_LOADING_TIMEOUT_MS),
    RN_INPUT_TIMEOUT_MS: Number(env.RN_INPUT_TIMEOUT_MS),
    RN_INPUT_POLL_MS: Number(env.RN_INPUT_POLL_MS),
    RN_INPUT_POLICY: env.RN_INPUT_POLICY,
    authSource: env.authSource,
    sources: env.sources,
  };
}
