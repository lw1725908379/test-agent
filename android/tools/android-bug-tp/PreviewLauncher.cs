// 开发预览启动器。随程序嵌入组件，解压到当前用户目录并启动隔离窗口；不请求管理员权限。
// 这是功能未完成的预览版，禁止命名成正式交付件或宣称 TP 已通过。
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class PreviewLauncher {
    // 使用负载指纹隔离不同构建；用户数据目录由 Node 入口独立管理。
    private static string Digest(byte[] bytes) {
        using (var hash = SHA256.Create()) return BitConverter.ToString(hash.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
    }
    // 将已嵌入的包写到独立版本目录，拒绝任何越界路径或目录遍历。
    private static string Prepare() {
        byte[] bytes;
        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
        using (var memory = new MemoryStream()) { if (stream == null) throw new Exception("程序组件缺失"); stream.CopyTo(memory); bytes = memory.ToArray(); }
        string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RednameAndroidAllTpPreview", "runtime", Digest(bytes));
        string marker = Path.Combine(root, ".complete");
        if (File.Exists(marker)) return root;
        Directory.CreateDirectory(root);
        string prefix = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        using (var zip = new ZipArchive(new MemoryStream(bytes), ZipArchiveMode.Read)) {
            foreach (var entry in zip.Entries) {
                string destination = Path.GetFullPath(Path.Combine(root, entry.FullName.Replace('/', Path.DirectorySeparatorChar)));
                if (!destination.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) throw new Exception("程序组件路径不安全");
                if (String.IsNullOrEmpty(entry.Name)) { Directory.CreateDirectory(destination); continue; }
                Directory.CreateDirectory(Path.GetDirectoryName(destination));
                using (var src = entry.Open()) using (var dst = File.Create(destination)) src.CopyTo(dst);
            }
        }
        File.WriteAllText(marker, "ok", Encoding.UTF8); return root;
    }
    // 只运行本版本的组件；连接与传送均未接入，不变更设备或系统配置。
    [STAThread] private static void Main() {
        bool first; using (var mutex = new Mutex(true, "Local\\RednameAndroidCoordinateDataPreview", out first)) {
            if (!first) { MessageBox.Show("工具已打开，请使用当前窗口。", "迈阿密坐标清单"); return; }
            try {
                string root = Prepare();
                var start = new ProcessStartInfo(Path.Combine(root, "runtime", "node.exe"));
                start.Arguments = "\"" + Path.Combine(root, "android", "tools", "android-bug-tp", "start.mjs") + "\"";
                start.UseShellExecute = false; start.CreateNoWindow = true; start.WindowStyle = ProcessWindowStyle.Hidden;
                using (var child = Process.Start(start)) { child.WaitForExit(); if (child.ExitCode != 0) throw new Exception("程序启动失败，请联系维护者。"); }
            } catch (Exception e) { MessageBox.Show(e.Message, "Android 缺陷现场助手（预览）", MessageBoxButtons.OK, MessageBoxIcon.Error); }
        }
    }
}
