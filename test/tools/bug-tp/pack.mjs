#!/usr/bin/env node
/**
 * pack：把 bug-tp 打成可双击的独立目录/压缩包（自带 Node 运行时、playwright、配置与启动 exe）。
 *
 * 产物：dist/bug-tp/
 *   bug-tp.exe          双击入口（C# 启动器，调 runtime/node.exe app/run.mjs）
 *   config.json         用户配置：boardUrl / gameUrl / token / realm …
 *   app/                工具代码（run.mjs / board.mjs / panel.js / lib/*）
 *   node_modules/       playwright + playwright-core
 *   runtime/node.exe    便携 Node 运行时
 *   logs/               运行日志 / 结果 / 截图（首次运行创建）
 *   profile/            浏览器 profile（首次运行创建，保留看板 SSO 登录态）
 *
 * 用法：node test/tools/bug-tp/pack.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const HERE = import.meta.dirname;
const TEST = path.resolve(HERE, "../..");
const DIST = path.join(HERE, "dist");
const OUT = path.join(DIST, "bug-tp");

const log = (m) => console.log(`[pack] ${m}`);
const copyDir = (from, to) => { fs.rmSync(to, { recursive: true, force: true }); fs.cpSync(from, to, { recursive: true }); };
const copyFile = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); };

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, "app", "lib"), { recursive: true });
fs.mkdirSync(path.join(OUT, "runtime"), { recursive: true });
fs.mkdirSync(path.join(OUT, "node_modules"), { recursive: true });

// 1) 应用代码
for (const f of ["run.mjs", "board.mjs", "panel.js", "panel.html"]) copyFile(path.join(HERE, f), path.join(OUT, "app", f));
for (const f of fs.readdirSync(path.join(HERE, "lib"))) copyFile(path.join(HERE, "lib", f), path.join(OUT, "app", "lib", f));
if (fs.existsSync(path.join(HERE, "ext"))) copyDir(path.join(HERE, "ext"), path.join(OUT, "app", "ext"));
fs.writeFileSync(path.join(OUT, "app", "package.json"), JSON.stringify({ name: "bug-tp-app", private: true, type: "module" }, null, 2));
copyFile(path.join(HERE, "config.example.json"), path.join(OUT, "config.json"));
copyFile(path.join(HERE, "README.md"), path.join(OUT, "README.md"));
if (fs.existsSync(path.join(HERE, "docs"))) copyDir(path.join(HERE, "docs"), path.join(OUT, "docs"));
if (fs.existsSync(path.join(HERE, "lib", "README.md"))) copyFile(path.join(HERE, "lib", "README.md"), path.join(OUT, "app", "lib", "README.md"));

// 2) playwright 依赖
const require = createRequire(path.join(TEST, "package.json"));
const nm = path.dirname(path.dirname(require.resolve("playwright/package.json")));
for (const pkg of ["playwright", "playwright-core"]) {
  copyDir(path.join(nm, pkg), path.join(OUT, "node_modules", pkg));
}
log(`playwright 依赖来自 ${nm}`);

// 3) 便携 Node 运行时
const nodeSrc = process.execPath;
if (process.platform === "win32") {
  copyFile(nodeSrc, path.join(OUT, "runtime", "node.exe"));
  log(`runtime/node.exe ← ${nodeSrc}`);
} else {
  fs.rmSync(path.join(OUT, "runtime", "node"), { force: true });
  fs.symlinkSync(nodeSrc, path.join(OUT, "runtime", "node"));
  log(`runtime/node ← ${nodeSrc}（非 Windows 仅符号链接，打包目标为 Windows）`);
}

// 4) 启动器 exe（Windows：用系统自带 csc 编译 C# 启动器；失败则退化为 .cmd）
const CSC = "C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe";
const cs = `using System;
using System.Diagnostics;
using System.IO;
class B {
  static int Main(string[] args) {
    string dir = Path.GetDirectoryName(System.Reflection.Assembly.GetExecutingAssembly().Location);
    string node = Path.Combine(dir, "runtime", "node.exe");
    string app = Path.Combine(dir, "app", "run.mjs");
    if (!File.Exists(node) || !File.Exists(app)) {
      Console.Error.WriteLine("安装包不完整：缺少 runtime/node.exe 或 app/run.mjs");
      return 2;
    }
    string extra = "";
    bool noPause = false;
    foreach (var a in args) {
      if (a == "--no-pause") noPause = true;
      extra += " \\"" + a.Replace("\\"", "\\\\\\"") + "\\"";
    }
    var psi = new ProcessStartInfo(node, "\\"" + app + "\\"" + extra) { UseShellExecute = false, WorkingDirectory = dir };
    var p = Process.Start(psi);
    p.WaitForExit();
    if (!noPause && Environment.UserInteractive) {
      Console.WriteLine("按回车键关闭窗口（--no-pause 可跳过）...");
      Console.ReadLine();
    }
    return p.ExitCode;
  }
}`;
let exeBuilt = false;
if (process.platform === "win32" && fs.existsSync(CSC)) {
  const csFile = path.join(DIST, "bug-tp-launcher.cs");
  fs.writeFileSync(csFile, cs);
  try {
    execFileSync(CSC, ["/nologo", "/optimize+", "/out:" + path.join(OUT, "bug-tp.exe"), csFile], { stdio: "inherit" });
    exeBuilt = fs.existsSync(path.join(OUT, "bug-tp.exe"));
  } catch (e) { log(`csc 编译失败：${String(e?.message ?? e)}`); }
}
if (!exeBuilt) {
  fs.writeFileSync(path.join(OUT, "bug-tp.cmd"), "@echo off\r\ncd /d \"%~dp0\"\r\n\"runtime\\node.exe\" \"app\\run.mjs\" %*\r\npause\r\n");
  log("未生成 bug-tp.exe，已退化生成 bug-tp.cmd");
} else {
  log("bug-tp.exe 已生成");
}

// 5) 压缩包
if (process.platform === "win32") {
  const zip = path.join(DIST, "bug-tp-win.zip");
  fs.rmSync(zip, { force: true });
  try {
    execFileSync("powershell", ["-NoProfile", "-Command", `Compress-Archive -Path '${OUT}' -DestinationPath '${zip}' -Force`], { stdio: "inherit" });
    if (fs.existsSync(zip)) log(`压缩包 ${zip}（${(fs.statSync(zip).size / 1024 / 1024).toFixed(1)} MB）`);
  } catch (e) { log(`压缩失败：${String(e?.message ?? e)}`); }
}

const size = (dir) => {
  let total = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    total += e.isDirectory() ? size(p) : fs.statSync(p).size;
  }
  return total;
};
log(`目录 ${OUT}（${(size(OUT) / 1024 / 1024).toFixed(1)} MB）`);
