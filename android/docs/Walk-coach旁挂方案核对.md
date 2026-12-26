# Walk-coach 旁挂方案核对

当前 Hybrid 1.0.0 没有找到可由外装插件使用的受支持遥测入口。ADB、系统触屏和屏幕采集可以放在 App 外。位置、速度、移动实际使用的镜头 yaw 和样本时间需要由当前游戏进程导出，再关联到手机上的账号、角色和场景。只读旁挂适合做消费者，App 仍须具备相应的数据生产端。

| 做法 | 适用范围 | 当前 Hybrid 的判断 |
|---|---|---|
| Unity [PlayerConnection](https://docs.unity3d.com/2022.3/Documentation/ScriptReference/Networking.PlayerConnection.PlayerConnection.Send.html) 与真机 [Profiler](https://docs.unity3d.com/2022.3/Documentation/Manual/profiler-profiling-applications.html) | 已有接入的 Player 可连接 Unity 工具。自定义字段可由 Player 主动发送。Profiler 常用于性能计数和帧分析。 | 未找到 walk-coach 的自定义消息生产端。Win/PC 接收器或 Profiler 本身不会生成游戏逻辑 yaw 和连接绑定。 |
| Unity [Android 原生插件](https://docs.unity3d.com/6000.0/Documentation/Manual/AndroidNativePlugins.html) 或 App 间服务 | 宿主集成插件后，可通过它导出已选字段。伴侣 App 可以消费宿主已经注册并授权的服务。 | Android [应用沙盒](https://source.android.com/docs/security/app-sandbox) 隔离不同 App。单独安装一个 APK 无法读取现有 Hybrid 进程内的角色和镜头。 |
| [AssetBundle](https://docs.unity3d.com/6000.0/Documentation/Manual/AssetBundlesIntro.html) 或产品支持的热更新 | AssetBundle 可分发资源与配置。若宿主已经有获授权的运行时代码加载机制，也可以评估是否可热更新现有遥测模块。 | AssetBundle 不包含程序集。当前 Hybrid 源码未找到可独立安装诊断代码的入口。 |
| 观战或回放、画面旁挂 | 可用于位姿、画面或输入链路的辅助取证。 | 产品的镜头回放按观战策略开启，输出渲染镜头。未验证当前序章会话会产生这一数据，也未验证有可读取的实时接口。外部输入和图像可帮助校准热区，无法据此确认同一会话的完整运动状态。 |

## RED NAME 已核对的入口

- Unity 的 `RnWebViewUiOverlay.SetupHostedOverlay` 打开本地 `index.html`。Android 的 `RnAndroidWebViewBridge.serveLocalAsset` 优先读 APK 内 `ui_overlay`，再尝试本地目录和游戏资产。远端只在未找到 `assets/` 资源时补取。打包校验也要求存在 `assets/ui_overlay/index.html`。这条资源链上没有找到可替换现有入口或追加诊断模块的受支持发布方式。
- `game/src/net/client.ts` 的 `recordCamera` 默认关闭。源码中的 `replay.camera` 发送的是 `RenderedCamera` 的回放样本，`game/server/gamesvr/room.ts` 按观战策略下发启用信息。代码存在不能证明真机当前序章连接在发送这些帧，也不能将渲染镜头直接当作 `Input.frame` 计算步行时使用的 `movementYaw`。
- 最近的 [真机结果](../.reports/runs/walk-real-device-20261217-check/result.json) 记录当前包未设 `DEBUGGABLE`，Unity 前台的运动遥测等到超时。本轮仅作源码和官方文档核对，没有操作手机或改产品。

## 建议的交付边界

将 [遥测补丁](../product/walk-motion-export.patch) 作为一次 test 专用构建的最小改动。现有补丁在 Hybrid 叠层取数，由 Android 桥输出白名单日志，PC 按原有 ADB/Playwright 流程读取。补丁未改 Unity C# 或 IL2CPP 逻辑。打包器 `forgeaxN/app-packager/lib/hybrid.mjs` 已支持从 `hybrid.exportRoot` 校验并暂存现成的 `unityLibrary`。可优先核对已有导出是否可用，以及能否在 Gradle 阶段重建受影响的 HUD WebView Android 模块和叠层资源。此前未实际走过这个缩短构建的路径，仍须通过现有校验并签出 QA APK。

遥测出口落地以后，路线、校准、控制器和 Playwright 用例继续放在 `android/` 独立迭代，改这些内容不需重打包。若产品方能指出当前 APK 已内置的、可使用的 test 诊断或签名热更入口，可先用只读 P0 验证，要求当前绑定、可用 yaw 和新鲜度都满足 [评审契约](<Android walk-coach 方案与评审清单.md>)。

## 原包旁挂实测

- 真机确认 Unity Activity 运行于独立的 `:unity`，已修正探针，改从 Activity 实际进程读日志。支持用 `RN_ANDROID_PACKAGE` 显式指定授权的 QA 并存包。按正确进程[复跑 P0](../.reports/runs/walk-unity-pid-p0-20261217/result.json)，专用 tag 仍为 0 条，首帧超时。
- [内存截图探针](../tools/visual-sidecar.mjs) 读取三帧 2376×1080。单帧 ADB PNG 抓取耗时 1763–1780ms，OCR 未命中罗盘或白名单界面标记，不能据此断言界面不存在。三秒 H.264 流首字节 521ms，验证了传输，尚未解码或测每帧端到端时延。[只读摘要](../.reports/runs/walk-visual-sidecar-20261217/visual.json) 和 [视频统计](../.reports/runs/walk-visual-sidecar-20261217/video-stream.json) 均未保存画面或 OCR 原文。
- 设定唯一设备的 `RN_ANDROID_ADB`、`RN_ANDROID_SERIAL` 和新的 `RN_ANDROID_RUN_ID` 后，可运行 `node android/tools/visual-sidecar.mjs` 重取白名单结果。上述实测均未发送触控、重置或换包。按用户调整，暂缓 walk-coach，转查 NPC 实时定位和 GM 传送。
