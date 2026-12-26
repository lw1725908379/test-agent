#!/usr/bin/env node
/**
 * launch-lanes-chrome：在**当前用户会话**（有硬件 GPU）拉起三路 lane 的无头 Chrome。
 *
 * 背景：RnRunner 以 Windows 服务（Session 0 / LocalSystem）运行时拿不到硬件 GPU，
 * headless Chrome 会退回 SwiftShader 软光栅，三路并发直接吃满 CPU；因此 lane Chrome
 * 需在交互式用户会话启动，由前端的单入口 runner 通过 CDP 复用（runner 仍单入口 8787）。
 *
 * 用法（在用户终端执行一次，随后 runner 自动复用；空闲页面由 runner 自动 park）：
 *   node test/scripts/launch-lanes-chrome.mjs
 *   node test/scripts/launch-lanes-chrome.mjs --only=lane-a
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadEnv } from "../env.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEST = path.resolve(HERE, "..");
const REPO = path.resolve(TEST, "..");
const LANES_FILE = path.join(TEST, "runner", "lanes.json");
const argv = process.argv.slice(2);
const argOf = (name, def = null) => {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return def;
  const eq = hit.indexOf("=");
  return eq < 0 ? true : hit.slice(eq + 1);
};
const only = String(argOf("only", "") || "").split(",").filter(Boolean);
const cfg = JSON.parse(fs.readFileSync(LANES_FILE, "utf8"));
const env = loadEnv();
const baseUrl = `${new URL(env.RN_BASE_URL).origin}/game`;
const headless = String(process.env.RN_HEADLESS ?? "1").trim() !== "0";
const viewport = headless ? String(process.env.RN_HEADLESS_VIEWPORT || "960x540") : "1920x1080";

async function cdpUp(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch { return false; }
}

for (const lane of cfg.lanes || []) {
  if (only.length && !only.includes(lane.id)) continue;
  const port = Number(lane.cdpPort);
  if (await cdpUp(port)) { console.log(`[lanes] ${lane.id} already running on :${port}`); continue; }
  const home = path.resolve(REPO, lane.home || `.runs/lanes/${lane.id}`);
  fs.mkdirSync(home, { recursive: true });
  const out = fs.openSync(path.join(home, "chrome.log"), "a");
  const args = [
    path.join(REPO, "tools/recorder/lumine2/launch-game-chrome.mjs"),
    `--profile=${path.resolve(REPO, lane.profile)}`,
    `--cdp-port=${port}`,
    `--viewport=${viewport}`,
    `--url=${baseUrl}`,
    ...(lane.enter !== false ? ["--enter"] : []),
    ...(headless ? ["--headless"] : []),
  ];
  const child = spawn(process.execPath, args, { cwd: REPO, env: { ...process.env, RN_HEADLESS: headless ? "1" : "0", RN_ENV_FILE: path.join(home, ".env.lane") }, detached: true, stdio: ["ignore", out, out], windowsHide: true });
  child.unref();
  for (let i = 0; i < 45; i += 1) {
    await new Promise((r) => setTimeout(r, 1000));
    if (await cdpUp(port)) break;
  }
  console.log(`[lanes] ${lane.id} launched pid=${child.pid} cdp=${port} ${(await cdpUp(port)) ? "ready" : "timeout"}`);
}
