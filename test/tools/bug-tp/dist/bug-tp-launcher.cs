using System;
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
      extra += " \"" + a.Replace("\"", "\\\"") + "\"";
    }
    var psi = new ProcessStartInfo(node, "\"" + app + "\"" + extra) { UseShellExecute = false, WorkingDirectory = dir };
    var p = Process.Start(psi);
    p.WaitForExit();
    if (!noPause && Environment.UserInteractive) {
      Console.WriteLine("按回车键关闭窗口（--no-pause 可跳过）...");
      Console.ReadLine();
    }
    return p.ExitCode;
  }
}