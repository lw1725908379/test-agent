/**
 * runner 读回退适配：本地文件存在时完全走原逻辑；本地缺失且 readFallback 开启时从 COS 取。
 * 仅由 test/runner/server.mjs 的 serveFile / streamLog / download 在缺失分支调用。
 */
import fs from "node:fs";
import { loadCosConfig, CosClient, CosError, DEFAULT_CONFIG_FILE } from "../../tools/cos-sync/cos-client.mjs";

let cached = { key: null, cfg: null, enabled: false, client: null };

function current() {
  let mtime = 0;
  try { mtime = fs.statSync(DEFAULT_CONFIG_FILE).mtimeMs; } catch { /* ignore */ }
  const envKey = [
    process.env.COS_SYNC_CONFIG || "",
    process.env.RN_COS_READ_FALLBACK || "",
    process.env.COS_ENDPOINT || "",
    process.env.COS_BUCKET || "",
    process.env.COS_PREFIX || "",
    process.env.COS_SECRET_ID ? "sid" : "",
    process.env.COS_SECRET_KEY ? "skey" : "",
  ].join("|");
  const key = `${DEFAULT_CONFIG_FILE}|${mtime}|${envKey}`;
  if (cached.key === key && cached.client) return cached;
  const cfg = loadCosConfig();
  let enabled = cfg.readFallback?.enabled === true;
  const envFlag = process.env.RN_COS_READ_FALLBACK;
  if (envFlag !== undefined && envFlag !== "") enabled = /^(1|true|yes|on)$/i.test(envFlag);
  if (!cfg.enabled) enabled = false;
  let client = null;
  if (enabled) {
    try { client = new CosClient(cfg); } catch { client = null; enabled = false; }
  }
  if (cached.client && cached.key !== key) {
    try { cached.client.close(); } catch { /* ignore */ }
  }
  cached = { key, cfg, enabled, client };
  return cached;
}

export function cosReadEnabled() {
  const c = current();
  return Boolean(c.enabled && c.client);
}

export function cosReadConfig() {
  return current().cfg;
}

export async function cosOpenStream(relKey) {
  const c = current();
  if (!c.enabled || !c.client) throw new CosError("cos read fallback disabled", { code: "disabled" });
  return c.client.openObjectStream(relKey);
}

export async function cosGetBuffer(relKey) {
  const c = current();
  if (!c.enabled || !c.client) throw new CosError("cos read fallback disabled", { code: "disabled" });
  return c.client.getObjectBuffer(relKey);
}

export function cosErrorInfo(error) {
  if (error instanceof CosError) {
    return { status: Number(error.status) || 0, code: error.code || "", requestId: error.requestId || "" };
  }
  if (error && typeof error === "object" && "status" in error) {
    return { status: Number(error.status) || 0, code: error.code || "error", requestId: "" };
  }
  return { status: 0, code: "error", message: String(error?.message || error) };
}
