# Android 真机连接与只读检查（整合版）

适用工作区：`D:\codes\redname-agent-testing-20261218\redname-agent-testing\android`。这是 personal-PC 接手用的单设备流程；产品客户端与 server 仓库只读，PC `test/` 与 Android 隔离。

## 本机现状（2026-12-18）

- 官方 Android Platform Tools 已下载到本次工作目录 `work\platform-tools-download\platform-tools\adb.exe`，ADB 37.0.3；系统 PATH 未修改。
- 2026-12-18 用户在正常 PowerShell 启动 ADB 后，本执行环境复用该服务，已确认唯一 V2408A 状态 device。QA Hybrid 1.0.0 的 HybridUnityActivity 在前台，两个 QA provider 均存在；dumpsys package 未检出 DEBUGGABLE 标记，转发数为零。专用 Android 账号和 PC 隔离配置不存在，test 环境、账号绑定和 QA endpoint 尚未验证。此前 ADB USB trace 错误 5 发生在当前受限执行环境自行打开接口时；现已借助用户启动的服务连接。
- 工作区未发现 `android/node_modules` 或交接文档中的临时 `qa-navigation-probe-20261218/run.mjs`；Node 为 v22.22.1，项目兼容性未验证。仓库包含大量既有改动，勿清理或覆盖。

## 一、快速开始（推荐：`rn.cmd` 一键连接与持久化配置）

Node 不在 PATH 时优先用 Windows 包装脚本 `android\scripts\rn.cmd`（自动查找 Node，也可用 `RN_ANDROID_NODE` 指定 `node.exe`）。首次连接只需一次：

```powershell
cd D:\codes\redname-agent-testing-20261218\redname-agent-testing
# 首次（或换 adb/scrcpy/设备时）：校验唯一已授权设备并写入本机 .config/android.json
.\android\scripts\rn.cmd connect `
  --adb 'C:\Users\17259\Documents\Codex\2026-12-18\new-chat-6\work\platform-tools-download\platform-tools\adb.exe' `
  --scrcpy 'C:\Users\17259\Documents\Codex\2026-12-18\new-chat-6\work\scrcpy-v3.3.4\scrcpy-server-v3.3.4.jar' `
  --display 2376x1080 --stick-x 327 --stick-y 797 --stick-radius 96 --flat-y 8.4
```

- `adb` 已在 PATH 或 `ANDROID_HOME` 中时可省略 `--adb`；`--display` 省略时按设备 `wm size` 自动识别并规范为横屏；摇杆校准仅 `face/spec` 需要，可之后用 `config` 补。
- `.config/android.json` 已加入 `.gitignore`，只保存路径、串号、包名、显示和摇杆校准；含 `password/token/openid/session/secret` 等疑似密钥键会直接拒绝。串号仅保存在本机忽略文件中，终端/证据/文档不回显。
- 优先级：环境变量 `RN_ANDROID_*` > `.config/android.json`；`connect/config` 的选项写入配置，之后运行其他命令不必再填写环境变量。`RN_ANDROID_CONFIG` 可覆盖配置文件路径。

日常只需简单命令：

```powershell
.\android\scripts\rn.cmd doctor              # 只读：配置/ADB/设备/包与 QA provider/前台/forward/工具
.\android\scripts\rn.cmd preflight           # 只读核验（先打开 RedName 并登录/进入场景）
.\android\scripts\rn.cmd face --confirm-drag # 面向动作真机验证（不登录/reset/TP/走位/对话）
.\android\scripts\rn.cmd spec --confirm-run  # ROW-012-014 全流程（真实登录/reset/走位/面向/对话，谨慎）
.\android\scripts\rn.cmd config --show       # 查看持久化配置（串号不回显）
.\android\scripts\rn.cmd config --scrcpy '<server.jar>'   # 离线补充/修改单项配置
.\android\scripts\rn.cmd --help              # 全部命令、选项与示例
```

保护边界：`connect/config/doctor` 只读本机配置与设备状态，不启动、重置或清除 App；`face` 真实发送右侧空白区拖动，必须 `--confirm-drag`（或 `RN_ANDROID_FACE_DRAG_CONFIRM=1`）；`spec` 会执行真实登录/reset/走位/面向/对话，必须 `--confirm-run`（或 `RN_ANDROID_SPEC_CONFIRM=1`）。所有子命令沿用 `android/.reports/runs/<runId>/` 证据目录与产品日志强制门禁。

## 二、手动/CI 环境变量方式（可选，等价）

仍可在 PowerShell 会话中手动设置变量（或由 CI 注入）；不使用 `.config` 时的等价流程：

```powershell
$adbPath = 'C:\Users\17259\Documents\Codex\2026-12-18\new-chat-6\work\platform-tools-download\platform-tools\adb.exe'
& $adbPath devices -l
$rows = @(& $adbPath devices | Where-Object { $_ -match '^\S+\s+\S+' -and $_ -notmatch '^List of devices' })
if ($rows.Count -ne 1 -or $rows[0] -notmatch '^\S+\s+device\s*$') { throw '需要且只能连接一台已授权设备' }
$env:RN_ANDROID_ADB = $adbPath
$env:RN_ANDROID_SERIAL = ($rows[0] -split '\s+')[0]
$env:RN_ANDROID_PACKAGE = 'com.lqoasispteltd.redname.hybrid.dev'
```

建立连接时手机需解锁、开启开发者选项与 USB 调试；出现 RSA 授权弹窗时勾选“始终允许”并允许；空列表、`unauthorized`、`offline` 或多设备时停止并排查线材/USB 模式/驱动。不要开放 ADB TCP，也不要为排障关闭他人的 ADB server、进程或 forward。

只读核验（不主动启动、重置或清除 App）：

```powershell
& $env:RN_ANDROID_ADB -s $env:RN_ANDROID_SERIAL shell dumpsys activity activities |
  Select-String 'topResumedActivity' | Select-Object -First 1
& $env:RN_ANDROID_ADB -s $env:RN_ANDROID_SERIAL shell dumpsys package $env:RN_ANDROID_PACKAGE |
  Select-String 'versionName=|versionCode=|DEBUGGABLE|QaDiagMainProvider|QaDiagUnityProvider' | Select-Object -First 20
& $env:RN_ANDROID_ADB forward --list
```

账号、凭据和 session 不从另一台工作站复制，也不写入 `.config`；不要输出 token、完整 openid、设备串号或未验证脱敏的截图。Unity 前台、包、QA provider、环境、账号或唯一设备任一未核实均停止后续动作。

## 三、现有通道与取舍

- **ADB**：设备发现、前台和包检查；USB 调试是基础。
- **壳 CDP**：`android/device/app.mjs` 使用随机本机 forward，并校验前台、包和目标；只代表壳页面，不能证明 Unity 登录或场景状态。`android/tools/target-inspect.mjs` 当前硬编码非 `.dev` 包，不能把其 packageMatches=false 单独解释为目标包错误。
- **Unity QA 回环**：`android/device/qa-diag.mjs` 使用设备端 18790，分配随机本机端口，finally 只删除本次 forward；可读 host/status 等。先核验当前会话绑定，HTTP 200 不等于通过。
- **运动 P0**：现有 walk 探针仍消费旧 `RnQaWalkV1`，与新版 `/__qa/trajectory` 不匹配；历史超时不是位置数据不存在的证明。需适配并验证连接、角色、账号、场景代次、序号、设备单调时间和新鲜度，切场或断线失败关闭。`camYaw` 为弧度，控制器需要角度；方向仍须真机校准。
- **P1/P2**：P0 和同连接剧情 oracle 通过后，才可在安全区域做多方向短推与释放校准；路线须验证高度、楼层和 live reach。历史 300ms 短推、39.75m 候选路径（Y 缺失）均不算完整寻路通过。

## 四、去重与历史冲突

旧 `docs/pc_phone_usb_connection_api.md` 描述另一仓库的 uiautomator2、固定端口 CDP 与截图流，可作架构参考；其中清数据、重启、停止占用进程、删除固定 forward 等步骤不用于本次工作。单一权威入口建议按本文件 → Android README → `android/docs/Android探针与walk-coach接入.md` → `android/docs/Unity只读诊断交付契约.md` 阅读；`android/docs/QA诊断接口对齐.md` 含早于 2026-12-18 真机验证的历史判断，需结合较新记录，不得当成本机现状。

不执行 GM、reset、teleport 或触控来让检查通过。不上传原始水印截图；新的 run 应有独立 ID 和证据目录，记录真实结果、限制及本次拥有的资源清理情况。



