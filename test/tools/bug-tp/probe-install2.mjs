/**
 * Probe (decisive): which mechanism installs an unpacked/CRX extension into system Chrome 158
 * with a custom --user-data-dir?
 *
 * Detection uses a debug port on the ISOLATED PROBE PROFILE ONLY (never the human game window):
 *   - /json/list shows a service_worker target for chrome-extension://<id>/background.js
 *   - the extension's worker polls our local HTTP server (behavioural proof)
 *
 * Usage: node probe-install2.mjs <mode>
 *   mode = load-extension | load-extension-noflag | prefs | external-json | policy-forcelist
 */
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";

const HERE = import.meta.dirname;
const mode = process.argv[2] || "load-extension";
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const EXT = path.resolve(path.join(HERE, "ext"));
const PROFILE = path.resolve(path.join(HERE, `probe-profile-${mode}`));

let hits = 0;
const server = http.createServer((req, res) => {
  if (req.url === "/api/pending-go") hits += 1;
  if (req.url === "/ext.json") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ name: "RED NAME bug-tp", version: "1.0.0", update_url: `http://127.0.0.1:${port}/ext.json` }));
    return;
  }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ ok: true, job: null }));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
console.log(`[probe] mode=${mode} tool server :${port}`);

const dbgPort = await new Promise((res) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); });
});

// manifest + config for the probe copy of the extension
const probeExt = path.join(PROFILE, "ext-probe");
fs.rmSync(PROFILE, { recursive: true, force: true });
fs.mkdirSync(probeExt, { recursive: true });
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, "manifest.json"), "utf8"));
fs.writeFileSync(path.join(probeExt, "manifest.json"), JSON.stringify(manifest));
for (const f of ["background.js", "isolated.js", "page.js"]) {
  fs.copyFileSync(path.join(EXT, f), path.join(probeExt, f));
}
fs.writeFileSync(path.join(probeExt, "config.js"), `const BUG_TP_TOOL = "http://127.0.0.1:${port}";\n`);

const args = [`--user-data-dir=${PROFILE}`, `--remote-debugging-port=${dbgPort}`, "--remote-debugging-address=127.0.0.1",
  "--no-first-run", "--no-default-browser-check", "--disable-hang-monitor"];

if (mode === "load-extension") {
  args.push(`--load-extension=${probeExt}`, "--disable-features=DisableLoadExtensionCommandLineSwitch");
} else if (mode === "load-extension-noflag") {
  args.push(`--load-extension=${probeExt}`);
} else if (mode === "prefs") {
  const def = path.join(PROFILE, "Default");
  fs.mkdirSync(def, { recursive: true });
  fs.writeFileSync(path.join(def, "Preferences"), JSON.stringify({
    extensions: { settings: { bugtppreefsidplaceholderforprobeextension: {
      path: probeExt, state: 1, location: 4, manifest,
      creation_flags: 0, from_webstore: false, path_format: "native",
    } } },
  }));
} else if (mode === "external-json") {
  const ee = path.join(PROFILE, "External Extensions");
  fs.mkdirSync(ee, { recursive: true });
  fs.writeFileSync(path.join(ee, "bugtpexternalprobeid.json"), JSON.stringify({
    external_update_url: `http://127.0.0.1:${port}/ext.json`,
  }));
} else if (mode === "policy-forcelist") {
  // HKCU policy: force-install an extension whose update manifest we serve locally.
  const key = "HKCU\\Software\\Policies\\Google\\Chrome\\ExtensionInstallForcelist";
  try {
    execFileSync("reg", ["add", key, "/v", "1", "/t", "REG_SZ", "/d", `bugtppolicyprobeid;http://127.0.0.1:${port}/ext.json`, "/f"], { stdio: "ignore" });
    console.log("[probe] wrote HKCU policy (will clean up)");
  } catch (e) { console.log("[probe] policy write failed:", String(e?.message ?? e).slice(0, 200)); }
}
args.push("about:blank");

console.log(`[probe] launching chrome (probe profile debug port :${dbgPort})`);
const child = spawn(CHROME, args, { stdio: "ignore", windowsHide: true });

let swIds = [];
const deadline = Date.now() + 25_000;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 700));
  try {
    const r = await fetch(`http://127.0.0.1:${dbgPort}/json/list`, { signal: AbortSignal.timeout(2000) });
    const list = await r.json();
    swIds = [...new Set(list.filter((t) => String(t.url || "").startsWith("chrome-extension://")).map((t) => String(t.url).split("/")[2]))];
    if (swIds.length) break;
  } catch { /* not up yet */ }
}
console.log(`[probe] extension targets: ${JSON.stringify(swIds)}`);

// give the worker a moment to poll
await new Promise((r) => setTimeout(r, 4000));
console.log(`[probe] RESULT mode=${mode} extTargets=${swIds.length} workerPollHits=${hits} => ${swIds.length && hits ? "LOADED+RUNNING" : swIds.length ? "LOADED(no poll)" : "NOT LOADED"}`);

try { child.kill(); } catch { /* ignore */ }
await new Promise((r) => setTimeout(r, 1000));
if (mode === "policy-forcelist") {
  try { execFileSync("reg", ["delete", "HKCU\\Software\\Policies\\Google\\Chrome\\ExtensionInstallForcelist", "/f"], { stdio: "ignore" }); } catch { /* ignore */ }
}
server.close();
process.exit(swIds.length ? 0 : 1);
