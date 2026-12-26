/**
 * Probe: which mechanism actually installs an unpacked extension into system Chrome 158
 * with a custom --user-data-dir?
 *
 * Detection is behaviour-based (not "Extensions dir"): the extension's background worker
 * polls http://127.0.0.1:<port>/api/pending-go, so a hit proves the extension code is running.
 *
 * Usage: node probe-install.mjs <mode>   mode = load-extension | prefs | external
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";

const HERE = import.meta.dirname;
const mode = process.argv[2] || "load-extension";
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PROFILE = path.join(HERE, `..\\..\\..\\.tmp-probe-${mode}`);
const EXT = path.join(HERE, "..", "..", "..", "test", "tools", "bug-tp", "ext");

let hits = 0;
const server = http.createServer((req, res) => {
  if (req.url === "/api/pending-go") hits += 1;
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ ok: true, job: null }));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
console.log(`[probe] tool server :${port}`);

// Write the real tool origin into the extension so its worker can reach us.
const extDir = path.resolve(EXT);
fs.mkdirSync(extDir, { recursive: true });
fs.writeFileSync(path.join(extDir, "config.js"), `const BUG_TP_TOOL = "http://127.0.0.1:${port}";\n`);

fs.rmSync(PROFILE, { recursive: true, force: true });
fs.mkdirSync(PROFILE, { recursive: true });

const args = [`--user-data-dir=${PROFILE}`, "--no-first-run", "--no-default-browser-check", "--disable-hang-monitor"];
if (mode === "load-extension") {
  args.push(`--load-extension=${extDir}`);
  args.push("--disable-features=DisableLoadExtensionCommandLineSwitch");
} else if (mode === "prefs") {
  // seed Default/Preferences with an unpacked-extension entry
  const defaultDir = path.join(PROFILE, "Default");
  fs.mkdirSync(defaultDir, { recursive: true });
  const prefsPath = path.join(defaultDir, "Preferences");
  const prefs = { extensions: { settings: {} } };
  const id = "bugtpprobeextensionidforprofileinjection000";
  prefs.extensions.settings[id] = {
    path: extDir.replace(/\\/g, "\\\\"),
    state: 1,
    location: 4,
    manifest: JSON.parse(fs.readFileSync(path.join(extDir, "manifest.json"), "utf8")),
    creation_flags: 0,
    from_webstore: false,
    incognito_content_settings: { incognito: true },
    install_time: String(Date.now()),
  };
  fs.writeFileSync(prefsPath, JSON.stringify(prefs));
} else if (mode === "external") {
  const extDir2 = path.join(PROFILE, "External Extensions");
  fs.mkdirSync(extDir2, { recursive: true });
  fs.writeFileSync(path.join(extDir2, "bugtpprobeextidforexternaljsoninstallation.json"), JSON.stringify({
    external_update_url: `http://127.0.0.1:${port}/ext.json`,
  }));
}
args.push("about:blank");

console.log(`[probe] mode=${mode} launching chrome`);
const child = spawn(CHROME, args, { stdio: "ignore", windowsHide: true });

const deadline = Date.now() + 20_000;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 500));
  if (hits > 0) break;
}
console.log(`[probe] RESULT mode=${mode} hits=${hits} => ${hits > 0 ? "EXTENSION RUNNING" : "NOT LOADED"}`);

// report where chrome recorded it, if anywhere
const prefsPath = path.join(PROFILE, "Default", "Preferences");
if (fs.existsSync(prefsPath)) {
  try {
    const p = JSON.parse(fs.readFileSync(prefsPath, "utf8"));
    const ids = Object.keys(p?.extensions?.settings ?? {});
    console.log(`[probe] Preferences.extensions.settings ids=${JSON.stringify(ids)}`);
  } catch { /* ignore */ }
}
try { child.kill(); } catch { /* ignore */ }
await new Promise((r) => setTimeout(r, 1200));
server.close();
process.exit(hits > 0 ? 0 : 1);
