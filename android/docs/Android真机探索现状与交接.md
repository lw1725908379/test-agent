# RED NAME Android 真机探索现状与交接

目标：在指定 USB 设备的 RED NAME Hybrid App 上，先验证实际摇杆和经纪人走位，再跑通 ROW-012 → ROW-013 → ROW-014。目标环境是 test；不切到手机浏览器，不修改 PC 测试。本文汇总既有证据，本轮未操作设备、安装 APK 或发起跑测。

## 已知事实和阻塞

| 事项 | 证据与边界 |
|---|---|
| 设备和会话 | 最近记录为 V2408A、`com.lqoasispteltd.redname.hybrid` 1.0.0（versionCode 1）、Unity 前台。此前 test 专用账号完成登录、建角及复用回归，参考[鉴权与建角前置](鉴权与建角前置.md)。这不保证当前会话仍有效，也不证明仍在序章起点。接手先重查设备、前台、账号与占用；不记录凭据、明文串号或未脱敏水印。 |
| 运动 P0 | [真机结果](../.reports/runs/walk-real-device-20261217-check/result.json) 记录原包 `debuggable=false`，探针收到 0 条样本，`motion-fresh-frame-timeout`。P1、P2 和序章均未执行；无触控、无截图。该结果只证明现有探针在该 run 未收到遥测。2026-12-17 16:10 修正进程绑定后的只读复跑 [walk-p0-unitypid-20261217](../.reports/runs/walk-p0-unitypid-20261217/result.json) 绑定 `:unity` PID 24096，仍为 0 条样本、`motion-fresh-frame-timeout`。 |
| 采样进程可能选错 | 原缺陷：`device/walk-motion.mjs` 用 `pidof <主包名>`，而 `HybridUnityActivity` 在 `:unity` 进程，会漏掉 Unity 日志。2026-12-17 已修复：`bindWalkDevice` 从 `dumpsys activity top` 的 ACTIVITY 记录解析前台 Activity 实际 PID，并在每次 `verify` 复查 PID；`RN_ANDROID_PACKAGE` 可配置 QA 包名。离线 11/11 通过；真机绑定 `:unity` PID 后仍 0 条 `RnQaWalkV1`，确认当前阻塞是原包非 debuggable 且未带遥测补丁。 |
| 壳 CDP 与系统 UI | CDP 曾验证 Chromium 壳；Unity 持有场景时壳可被停放，不能把壳页面当 Unity 状态。现有只读无障碍树未见可用游戏文本；如用原包探索，优先在真机画面识别控件，不依赖网页 DOM。 |
| 源码已有数据，但没找到同连接外部入口 | 产品仓 `e33eb722bb` 的 `unity/Assets/Scripts/RnMainController.cs:2148` 消费本地角色帧位置/速度，`:2586` 将 `YawRh` 用于移动输入；这是进程内数据。Hybrid journal 只描述生命周期；dev-bridge 自建控制器并接受输入，未经证实属于设备当前连接，不能作为只读旁路。后台仓 `ad3966a` 的 GMLocatePlayer / InspectSceneAuthority 只提供占座、Pod 或场景实例元数据，未找到包含当前 Unity 运动样本和镜头的既有只读 RPC。 |
| 运动和剧情是两套判据 | walk-coach 需要实时位置、速度、镜头方向及样本新鲜度，还需当前场景有效的路线和独立的目标可交互判据。序章另需当前连接的 `kol`、`prison_spit`、`prison_escaped`、`guide.done` 和 `loc`；静态档案、已完成状态、截图或占座不能替代这些断言。 |

## 原包优先：下一位 agent 可以怎么试

1. 重查指定授权设备、前台 Unity 实际 PID 与 test 会话；按产品支持的方式复核已有日志或诊断入口。只在能绑定当前账号、场景、连接代次并验证样本新鲜度时承认运动 P0。若无入口，停止继续猜测，记录准确阻塞。不启动第二个游戏连接、不绕过包的调试限制。
2. 可独立做**原包视觉探索**：经授权用真实系统触控在安全净空处短推、松手，记录前后可见反馈；再探索走到经纪人提示。从新鲜画面定位摇杆和提示，截图/录像先脱敏。只记「视觉输入有效」「经纪人提示可见」等实际观察；不能算 P1/P2 的遥测闭环通过，也不能把开环回放当 walk-coach。不得为了试跑擅自重置序章或账号。
3. 若目标是闭环验收且原包无入口，走产品提单：提供可绑定同一 Unity 连接的只读运动遥测。明确环境、角色、场景/连接代次、坐标系/单位、XYZ、平面速度、移动使用的镜头 yaw、序号与单调采样时间；旧帧、断线或切场明确不可用。业务状态另按剧情契约交付。先收帧 → 校准持续摇杆 → 验证当前场景路线 → 验证交互可达 → 才跑序章。

## 补丁路线：交付前的问题

- [运动补丁](../product/walk-motion-export.patch) 导出移动叠层在模拟步进后观察到的角色和输入状态，经 Java 桥写入 `RnQaWalkV1`；不直接改坐标或代发游戏动作。它**只补运动，不补序章业务字段**。
- 补丁适用性与 10 项离线回归已检查；Android 原生编译、新 APK 安装、真机收帧及帧耗时尚未验证。尚无已找到的诊断 APK 本地路径。安装前应由构建方交付同时包含 QA Web 叠层及新 Java 桥的 test 专用并存包，核实包名、签名、版本、`DEBUGGABLE`、叠层开关和实际后端；仅改壳资源或只传 `--dev` 不足以证明成包可用。
- 探针还有主包名硬编码和 PID 绑定问题。安装诊断包前先约定 QA 包名，验证脚本选择该包前台 Unity 进程，并只读取该进程的白名单日志。正式包不得输出遥测；QA 测试需记录跨桥采样开销和初始样本延迟。

接手入口：[walk-coach 评审](<Android walk-coach 方案与评审清单.md>)、[探针运行手册](Android探针与walk-coach接入.md)、[Unity 诊断契约](Unity只读诊断交付契约.md)、[序章迁移调研](ROW-012-014迁移调研.md)。交付同一 run 的逐门结果、脱敏证据路径和停止原因；未运行、缺判据和实际失败分别报告。
