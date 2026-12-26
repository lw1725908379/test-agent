# 本次 Android intro 运行结论

2026-12-18 personal-PC；测试仓库 HEAD `ba8aca1118bd`，Android 文件为当前未跟踪工作树。没有重新登录、建角、reset、GM 或触控。

## 结果

1. 唯一授权设备、QA 包与两个 provider 确认；用户确认本机无并行 PC 测试账号及当前无其他操作者。引入本机独占 lease 和跨机器操作者声明；该 lease 不构成跨机器分布式锁。
2. 手机壳现场验证 test 环境及 `/me` 匹配。profile 回读：已有昵称、无州归属、epoch 0、`prison_cleared=false`、有 sentence；直接复用，未调用 alias。
3. 调用 `launchIntroFromShell`：准备判决回执；本次 `route.view` 未复用席位，执行 `prison.enter`，HTTP 200、业务 code 0、状态 ACTIVE；随后观察到 HybridUnityActivity 前台。HTTP/席位不单独证明 Unity 成功。
4. 首次紧接切换时 QA 返回壳状态、route 未就绪，本轮 `personal-intro-20261218-01` 如实 blocked；后续只读复核确认 QA 来源 `hybrid-scene`、账号匹配、hasServer/routeReady/helloReceived、非初始化中、prison、角色和连接代次存在。剧情 `kol/prison_spit/prison_escaped/reach` 未暴露，`guide.done` 未完成权威判断，不能认定剧情起点通过。
5. 最新帧只读采样六条：序号及 WebView 单调时间递增，估算年龄上界约 53–73ms；静止、摇杆回中。该时间源并非设备开机时间，且接口未提供可验证文档代次；故仅为观察，不是正式 P0 或移动授权。首次增量每次取最旧帧产生积压并变陈旧，已单独保存失败观察。

## 验证与文件

- 账号与 intro 测试桩修复后 `node --test android/flows/account.test.mjs android/flows/intro-entry.test.mjs`：16 passed、0 failed；未放宽断言。
- 本次前置脚本 `android/scripts/intro-standalone.mjs` 复用现有账号和 intro 流程，仅支持已有有效壳会话和已有昵称，不会自动登录/建角/充值；添加了有限等待 Unity 就绪。该修订尚未真机复跑，不能称一键稳定完成所有前置。
- 最新工作树 SHA-256：`account.mjs` f20904e1530868bc37bb49eae653e3d68104e3067b247e5b2c4f26edede167c9；`account.test.mjs` a7629f67ba85abe3ad8eaf14940cc71dc059f9370e9154c7ab8031f34c5513da；`intro-entry.mjs` 4ebeaaf06e67aeff17e6a38cc5b42160f6cdc47df9f91135b237cbc20ff8823c；`intro-entry.test.mjs` a1135db49445d134703cd5b82a95fa1f57c58e1eee5e6ae137c0e71b588e7824；`intro-standalone.mjs` 7fdb93cf20477204e646eb7f33d597cbd82f940e436d861fcaaab515341ccc9a。
- 脱敏证据：`android/.reports/shell-profile-20261218-personal/result.json`；`android/.reports/personal-intro-20261218-01/result.json`；`android/.reports/unity-bind-20261218-01/result.json`；`android/.reports/qa-p0-observe-20261218-01/result.json`；`android/.reports/qa-p0-latest-20261218-01/result.json`。

## 待完成

正式 QA reader 尚未接入 walk probe；需要解决 WebView 文档代次和同一时钟绑定、样本新鲜度、镜头来源及角色/连接变化的失败关闭。P1 多方向校准、三维安全路径、live reach 和 P2 未验证。标准 `readAccountConfig()` 仍要求 PC 配置；旧 token 基线与新缓存仍是不同入口，不能手工覆盖。单命令无人值守登录、建角、会话恢复及独占冲突处理尚未完整实现和真机验收。
